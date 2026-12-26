package top.deardeer.worthit;

import java.io.*;
import java.net.ProtocolException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import okhttp3.*;

/** One download and its in-memory installation receipt. */
final class ApkDownload {
    static final int DEFAULT_LANES = 16;
    private static final int MIN_PART = 256 * 1024;
    private static final Pattern PROBE = Pattern.compile("bytes 0-0/([1-9][0-9]{0,17})");
    private final File directory;
    private final OkHttpClient client;
    private final Consumer<Progress> listener;
    private final Set<Call> calls = new HashSet<>();
    private final AtomicLong bytes = new AtomicLong();
    private final long started = System.nanoTime();
    private volatile boolean cancelled;
    private volatile File ready;
    private String digest;
    private long total, lastReport;
    private int active, peak;
    private boolean fallback;

    ApkDownload(File directory, OkHttpClient base, Consumer<Progress> listener) {
        this.directory = directory;
        this.listener = listener;
        client = base.newBuilder().followRedirects(false).retryOnConnectionFailure(false).build();
    }

    synchronized void cancel() {
        cancelled = true;
        ready = null;
        for (Call call : calls) call.cancel();
    }

    private void check() throws IOException {
        if (cancelled) throw new InterruptedIOException("Download cancelled");
    }

    static final class Progress {
        final long downloadedBytes, totalBytes, speedBytesPerSec;
        final int percent, activeLanes, peakLanes;
        final boolean fellBack;

        Progress(ApkDownload job, long now) {
            downloadedBytes = job.bytes.get();
            totalBytes = job.total;
            percent = totalBytes == 0 ? 0 : (int) (100.0 * downloadedBytes / totalBytes);
            speedBytesPerSec = (long) (downloadedBytes * 1e9 / Math.max(1, now - job.started));
            activeLanes = job.active;
            peakLanes = job.peak;
            fellBack = job.fallback;
        }
    }

    private synchronized void report(int delta, boolean force) {
        active += delta;
        peak = Math.max(peak, active);
        long now = System.nanoTime();
        if (!cancelled && (force || lastReport == 0 || now - lastReport >= 100_000_000L)) {
            lastReport = now;
            listener.accept(new Progress(this, now));
        }
    }

    File run(String url, String name, String expected, int lanes) throws IOException {
        if (url == null || name == null || !name.matches("[A-Za-z0-9][A-Za-z0-9._+-]{0,180}\\.apk")
            || expected == null || !expected.matches("[0-9a-fA-F]{64}")
            || (lanes != 1 && lanes != 4 && lanes != 8 && lanes != 16))
            throw new IOException("Invalid update arguments");
        HttpUrl endpoint = trusted(HttpUrl.parse(url));
        check();
        if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("Cannot open update cache");
        File[] old = directory.listFiles();
        if (old == null) throw new IOException("Cannot read update cache");
        for (File f : old) {
            if ((f.getName().endsWith(".apk") || f.getName().endsWith(".apk.part")) && !f.delete())
                throw new IOException("Cannot remove previous update");
        }
        File part = new File(directory, name + ".part");
        File target = new File(directory, name);
        if (!part.createNewFile()) throw new IOException("Update cache busy");
        try {
            download(endpoint, part, lanes);
            report(0, true);
            verify(part, expected);
            synchronized (this) {
                check();
                if (!part.renameTo(target)) throw new IOException("Cannot publish update");
                digest = expected;
                ready = target;
                return target;
            }
        } finally {
            if (part.exists() && !part.delete()) throw new IOException("Cannot remove incomplete update");
        }
    }

    File verified(String path) throws IOException {
        File file = ready;
        if (file == null || !file.getAbsolutePath().equals(path) || !file.equals(file.getCanonicalFile()))
            throw new IOException("Unverified update");
        verify(file, digest);
        check();
        return file;
    }

    private void verify(File file, String expected) throws IOException {
        MessageDigest sha;
        try {
            sha = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) != -1;) {
                check();
                sha.update(buffer, 0, n);
            }
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : sha.digest()) hex.append(Integer.toHexString(256 + (b & 255)).substring(1));
        if (!expected.equalsIgnoreCase(hex.toString())) throw new IOException("SHA-256 mismatch");
    }

    private static HttpUrl trusted(HttpUrl url) throws IOException {
        if (url == null || !url.isHttps() || url.port() != 443 || !url.username().isEmpty()
            || !url.password().isEmpty() || !(url.host().equals("github.com")
            || url.host().equals("objects.githubusercontent.com")
            || url.host().equals("release-assets.githubusercontent.com")))
            throw new ProtocolException("Invalid release URL");
        return url;
    }

    // Synchronous calls leave OkHttp's dispatcher when execute() returns headers.
    // Keep them cancellable until the response closes, including blocked body reads.
    private final class Pending implements AutoCloseable {
        final Call call;

        Pending(Call call) {
            this.call = call;
            calls.add(call);
        }

        @Override public void close() {
            synchronized (ApkDownload.this) { calls.remove(call); }
        }
    }

    private synchronized Pending request(HttpUrl url, String range, String tag) throws IOException {
        check();
        Request.Builder request = new Request.Builder().url(url).header("Accept-Encoding", "identity");
        if (range != null) request.header("Range", "bytes=" + range);
        if (tag != null) request.header("If-Range", tag);
        return new Pending(client.newCall(request.build()));
    }

    private void download(HttpUrl endpoint, File part, int lanes) throws IOException {
        for (int redirects = 0; redirects <= 5; redirects++) {
            String tag;
            try (Pending pending = request(endpoint, "0-0", null); Response probe = pending.call.execute()) {
                if (probe.isRedirect() && probe.header("Location") != null) {
                    endpoint = trusted(endpoint.resolve(probe.header("Location")));
                    continue;
                }
                if (probe.code() == 200) {
                    single(probe, part);
                    return;
                }
                Matcher match = PROBE.matcher(probe.header("Content-Range", ""));
                if (probe.code() != 206 || !match.matches()) throw new ProtocolException("Invalid range probe");
                total = Long.parseLong(match.group(1));
                tag = probe.header("ETag", "");
                InputStream in = probe.body().byteStream();
                if (in.read() < 0 || in.read() != -1) throw new ProtocolException("Invalid probe length");
            }
            if (!tag.matches("\"[!#-~]*\"")) {
                try (Pending pending = request(endpoint, null, null); Response full = pending.call.execute()) {
                    single(full, part);
                }
            } else {
                int count = (int) Math.max(1, Math.min(lanes, total / MIN_PART));
                parallel(endpoint, tag, part, count);
            }
            return;
        }
        throw new ProtocolException("Too many redirects");
    }

    private void single(Response response, File part) throws IOException {
        if (response.code() != 200) throw new ProtocolException("Expected full APK");
        fallback = true;
        total = Math.max(0, response.body().contentLength());
        report(1, true);
        try (OutputStream out = new FileOutputStream(part)) {
            InputStream in = response.body().byteStream();
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) != -1;) {
                check();
                out.write(buffer, 0, n);
                bytes.addAndGet(n);
                report(0, false);
            }
            if (total == 0) total = bytes.get();
            if (total == 0 || total != bytes.get()) throw new EOFException("Incomplete APK");
        } finally {
            report(-1, false);
        }
    }

    private void parallel(HttpUrl url, String tag, File part, int count) throws IOException {
        ExecutorService workers = Executors.newFixedThreadPool(count);
        CompletionService<Void> results = new ExecutorCompletionService<>(workers);
        try {
            long size = total / count, extra = total % count;
            for (int i = 0; i < count; i++) {
                long start = size * i + Math.min(extra, i);
                long end = start + size - 1 + (i < extra ? 1 : 0);
                results.submit(() -> {
                    report(1, false);
                    try {
                        segment(url, tag, part, start, end);
                        return null;
                    } finally {
                        report(-1, false);
                    }
                });
            }
            for (int i = 0; i < count; i++) results.take().get();
        } catch (ExecutionException e) {
            cancel();
            throw new IOException("APK segment failed", e.getCause());
        } catch (InterruptedException e) {
            cancel();
            throw new InterruptedIOException();
        } finally {
            workers.shutdownNow();
            // No writer may outlive cleanup, even when its peer failed first.
            boolean interrupted = false;
            while (!workers.isTerminated()) {
                try {
                    workers.awaitTermination(1, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    interrupted = true;
                }
            }
            if (interrupted) Thread.currentThread().interrupt();
        }
    }

    // OkHttp also signals a truncated fixed-length stream via ProtocolException.
    // Only our own entity checks rule out continuing at the committed offset.
    private static final class InvalidSegment extends IOException {
        InvalidSegment(String message) { super(message); }
    }

    private void segment(HttpUrl url, String tag, File part, long offset, long end) throws IOException {
        try (RandomAccessFile out = new RandomAccessFile(part, "rw")) {
            out.seek(offset);
            byte[] buffer = new byte[65536];
            for (int attempt = 0; ; attempt++) {
                String range = offset + "-" + end;
                try (Pending pending = request(url, range, tag); Response response = pending.call.execute()) {
                    if (response.code() >= 500 || response.code() == 408 || response.code() == 429)
                        throw new IOException("Service unavailable");
                    if (response.code() != 206 || !tag.equals(response.header("ETag"))
                        || !("bytes " + range + "/" + total).equals(response.header("Content-Range")))
                        throw new InvalidSegment("APK range or entity changed");
                    InputStream in = response.body().byteStream();
                    while (offset <= end) {
                        check();
                        int n = in.read(buffer, 0, (int) Math.min(buffer.length, end - offset + 1));
                        if (n < 0) throw new EOFException();
                        out.write(buffer, 0, n);
                        offset += n;
                        bytes.addAndGet(n);
                        report(0, false);
                    }
                    if (in.read() != -1) throw new InvalidSegment("Excess range bytes");
                    return;
                } catch (IOException e) {
                    check();
                    if (attempt == 3 || offset > end || e instanceof InvalidSegment) throw e;
                }
            }
        }
    }
}
