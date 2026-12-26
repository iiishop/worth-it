package top.deardeer.worthit;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.concurrent.*;
import okhttp3.OkHttpClient;
import okhttp3.Response;
import okhttp3.mockwebserver.*;
import okio.Buffer;
import org.junit.*;
import org.junit.rules.TemporaryFolder;

public class BodyCancelTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private static final String URL = "https://github.com/file";
    private static final String NAME = "a.apk";
    private static final int SIZE = 512 * 1024;
    private enum Stall { PROBE, FULL, RANGE }

    @Test public void probeBody() throws Exception { checkCancel(Stall.PROBE); }
    @Test public void fullBody() throws Exception { checkCancel(Stall.FULL); }
    @Test public void rangeBody() throws Exception { checkCancel(Stall.RANGE); }

    private void checkCancel(Stall stall) throws Exception {
        MockWebServer server = new MockWebServer();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        byte[] data = new byte[SIZE];
        String digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        CountDownLatch headers = new CountDownLatch(stall == Stall.RANGE ? 2 : 1);
        server.setDispatcher(new Dispatcher() {
            @Override public MockResponse dispatch(RecordedRequest req) {
                if ("/retry".equals(req.getPath())) return new MockResponse().setBody(new Buffer().write(data));
                if (stall == Stall.FULL) return new MockResponse().setBody(new Buffer().write(data))
                    .throttleBody(SIZE / 2, 5, TimeUnit.SECONDS);
                String range = req.getHeader("Range").substring(6);
                MockResponse response = new MockResponse().setResponseCode(206).setHeader("ETag", "\"abc\"")
                    .setHeader("Content-Range", "bytes " + range + "/" + SIZE);
                if (range.equals("0-0")) {
                    response.setBody("a");
                    if (stall == Stall.PROBE) response.setBodyDelay(5, TimeUnit.SECONDS);
                    return response;
                }
                return response.setBody(new Buffer().write(data, 0, SIZE / 2))
                    .throttleBody(SIZE / 4, 5, TimeUnit.SECONDS);
            }
        });
        // Cancellation may deprioritize a route. Only advertise the address the server binds.
        InetAddress loopback = InetAddress.getLoopbackAddress();
        server.start(loopback, 0);
        try {
            OkHttpClient client = new OkHttpClient.Builder().dns(host -> java.util.List.of(loopback)).addInterceptor(chain -> {
                String path = chain.request().url().encodedPath();
                Response response = chain.proceed(chain.request().newBuilder().url(server.url(path)).build());
                if (stall != Stall.RANGE || !"bytes=0-0".equals(chain.request().header("Range")))
                    headers.countDown();
                return response;
            }).build();
            ApkDownload job = new ApkDownload(tmp.getRoot(), client, p -> {});
            File part = new File(tmp.getRoot(), NAME + ".part");
            Future<File> download = pool.submit(() -> job.run(URL, NAME, digest, 16));
            assertTrue(headers.await(2, TimeUnit.SECONDS));
            if (stall != Stall.PROBE) {
                for (int i = 0; i < 200 && part.length() == 0; i++) Thread.sleep(10);
                assertTrue(part.length() > 0);
            }
            Thread.sleep(100); // Let readers block in the five-second body pause.
            long start = System.nanoTime();
            job.cancel();
            ExecutionException failure = assertThrows(ExecutionException.class,
                () -> download.get(2, TimeUnit.SECONDS));
            assertTrue(failure.getCause() instanceof IOException);
            assertFalse(part.exists());
            assertFalse(new File(tmp.getRoot(), NAME).exists());

            // Reuse the same serial queue, HTTP client, cache and file name immediately.
            ApkDownload retry = new ApkDownload(tmp.getRoot(), client, p -> {});
            File installed = pool.submit(() -> retry.run("https://github.com/retry", NAME, digest, 16))
                .get(2, TimeUnit.SECONDS);
            assertArrayEquals(data, Files.readAllBytes(retry.verified(installed.getAbsolutePath()).toPath()));
            assertFalse(part.exists());
            long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
            System.out.println(stall + " cancel and verified retry in " + elapsed + " ms");
            assertTrue(stall + " cancel and retry took " + elapsed + "ms", elapsed < 2000);
        } finally {
            pool.shutdownNow();
            server.shutdown();
        }
    }
}
