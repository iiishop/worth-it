package top.deardeer.worthit;

import static org.junit.Assert.*;

import okhttp3.mockwebserver.*;
import okio.Buffer;
import java.io.*;

import java.net.InetAddress;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Random;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import okhttp3.OkHttpClient;
import org.junit.*;
import org.junit.rules.TemporaryFolder;

public class ApkDownloadTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private static final String URL = "https://github.com/download";
    private static final String NAME = "WorthIt-v2.0.0-release.apk";
    private final byte[] data = new byte[4 * 1024 * 1024];
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final CountDownLatch simultaneous = new CountDownLatch(16);
    private final CountDownLatch release = new CountDownLatch(1);
    private final AtomicInteger redirects = new AtomicInteger(), requests = new AtomicInteger();
    private MockWebServer server;
    private ApkDownload job;
    private volatile String mode = "resume";
    private volatile boolean resumed;
    private volatile ApkDownload.Progress last;
    private String hash;

    @Before public void start() throws Exception {
        new Random(12).nextBytes(data);
        hash = java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        server = new MockWebServer();
        server.setDispatcher(new Dispatcher() {
            @Override public MockResponse dispatch(RecordedRequest x) throws InterruptedException {
                if ("/download".equals(x.getPath())) {
                    redirects.incrementAndGet();
                    return new MockResponse().setResponseCode(302).setHeader("Location", mode.equals("unsafe")
                        ? "https://github.com.invalid/file" : "https://release-assets.githubusercontent.com/file?sig=x");
                }
                return serve(x);
            }
        });
        // Cancellation may deprioritize a route. Only advertise the address the server binds.
        InetAddress loopback = InetAddress.getLoopbackAddress();
        server.start(loopback, 0);
        OkHttpClient client = new OkHttpClient.Builder().dns(host -> java.util.List.of(loopback)).addInterceptor(chain -> {
            String path = chain.request().url().encodedPath() + (chain.request().url().query() == null ? "" : "?" + chain.request().url().query());
            return chain.proceed(chain.request().newBuilder()
                .url(server.url(path)).build());
        }).build();
        job = new ApkDownload(tmp.getRoot(), client, p -> last = p);
    }

    @After public void stop() throws IOException {
        release.countDown();
        server.shutdown();
        pool.shutdownNow();
    }

    private MockResponse serve(RecordedRequest x) throws InterruptedException {
        requests.incrementAndGet();
        if (!"/file?sig=x".equals(x.getPath())) return new MockResponse().setResponseCode(400);
        if (mode.equals("single") || (mode.equals("weak") && x.getHeader("Range") == null)) return new MockResponse().setBody(new Buffer().write(data));
        String[] range = x.getHeader("Range").substring(6).split("-");
        int a = Integer.parseInt(range[0]), b = Integer.parseInt(range[1]);
        if (b > 0) {
            if (!"\"tag\"".equals(x.getHeader("If-Range"))) return new MockResponse().setResponseCode(412);
            if (mode.equals("unavailable")) return new MockResponse().setResponseCode(503);
            simultaneous.countDown();
            if (mode.equals("cancel")) release.await(10, TimeUnit.SECONDS);
            if (mode.equals("resume")) simultaneous.await(5, TimeUnit.SECONDS);
            if (a > 0 && a < 262144) resumed = true;
        }
        MockResponse response = new MockResponse().setResponseCode(206)
            .setHeader("ETag", b > 0 && mode.equals("changed") ? "\"other\"" : "\"tag\"")
            .setHeader("Content-Range", "bytes " + a + "-" + b + "/" + data.length);
        if (mode.equals("weak")) response.setHeader("ETag", "W/\"tag\"");
        if (mode.equals("badRange") && b > 0) response.setHeader("Content-Range", "bytes 1-2/3");
        if (mode.equals("resume") && a == 0 && b > 0)
            return response.setBody(new Buffer().write(data, a, b - a + 1))
                .setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY);
        return response.setBody(new Buffer().write(data, a, b - a + 1));
    }

    @Test public void concurrentResumeAndInstallGuard() throws Exception {
        File file = job.run(URL, NAME, hash, ApkDownload.DEFAULT_LANES);
        assertEquals(0, simultaneous.getCount());
        assertEquals(1, redirects.get());
        assertTrue(resumed);
        assertEquals(16, last.peakLanes);
        assertEquals(data.length, last.downloadedBytes);
        assertArrayEquals(data, Files.readAllBytes(file.toPath()));
        assertThrows(IOException.class, () -> job.verified("/other.apk"));
        assertEquals(file, job.verified(file.getPath()));
        Files.write(file.toPath(), new byte[]{1});
        assertThrows(IOException.class, () -> job.verified(file.getPath()));
    }

    @Test public void cancelBlockedRequests() throws Exception {
        mode = "cancel";
        Future<File> result = pool.submit(() -> job.run(URL, NAME, hash, 16));
        assertTrue(simultaneous.await(5, TimeUnit.SECONDS));
        job.cancel();
        ExecutionException ex = assertThrows(ExecutionException.class, () -> result.get(2, TimeUnit.SECONDS));
        assertTrue(ex.getCause() instanceof IOException);
        assertEquals(0, tmp.getRoot().list().length);
    }

    @Test public void consumes200Once() throws Exception {
        mode = "single";
        File file = job.run(URL, NAME, hash, 16);
        assertArrayEquals(data, Files.readAllBytes(file.toPath()));
        assertEquals(1, requests.get());
        assertTrue(last.fellBack);
        assertEquals(1, last.peakLanes);
    }

    @Test public void wrongDigestLeavesNothingInstallable() {
        mode = "single";
        assertThrows(IOException.class, () -> job.run(URL, NAME, "0".repeat(64), 16));
        assertEquals(1, requests.get());
        assertEquals(0, tmp.getRoot().list().length);
        assertThrows(IOException.class, () -> job.verified(new File(tmp.getRoot(), NAME).getPath()));
    }

    @Test public void retriesAtMostThreeTimes() {
        mode = "unavailable";
        assertThrows(IOException.class, () -> job.run(URL, NAME, hash, 1));
        assertEquals(5, requests.get()); // probe, initial attempt, three retries
        assertEquals(0, tmp.getRoot().list().length);
    }

    @Test public void rejectsMismatchedOffsetWithoutRetry() {
        mode = "badRange";
        assertThrows(IOException.class, () -> job.run(URL, NAME, hash, 1));
        assertEquals(2, requests.get());
        assertEquals(0, tmp.getRoot().list().length);
    }

    @Test public void weakTagUsesFreshFullResponse() throws Exception {
        mode = "weak";
        File old = tmp.newFile("stale.apk");
        File file = job.run(URL, NAME, hash, 8);
        assertFalse(old.exists());
        assertTrue(last.fellBack);
        assertEquals(2, requests.get());
        assertArrayEquals(data, Files.readAllBytes(file.toPath()));
    }

    @Test public void refusesChangedEntity() {
        mode = "changed";
        assertThrows(IOException.class, () -> job.run(URL, NAME, hash, 4));
        assertTrue(requests.get() > 1);
        assertEquals(0, tmp.getRoot().list().length);
    }

    @Test public void checksRedirectAndFileName() {
        mode = "unsafe";
        assertThrows(IOException.class, () -> job.run(URL, "../bad.apk", hash, 4));
        assertThrows(IOException.class, () -> job.run(URL, NAME, hash, 4));
        assertEquals(1, redirects.get());
        assertEquals(0, requests.get());
    }
}
