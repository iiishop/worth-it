package top.deardeer.worthit;

import android.content.Context;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.io.RandomAccessFile;
import java.nio.channels.FileLock;
import java.nio.channels.OverlappingFileLockException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/** WebView can append to a torn LevelDB log even though recovery stops at the tear. */
final class IndexedDbWalRepair {
    private static final int BLOCK = 32768;
    private static final int HEADER = 7;
    private static final int FULL = 1, FIRST = 2, MIDDLE = 3, LAST = 4;
    private static final int[] CRC = crcTable();
    private static final Executor WRITER = Executors.newSingleThreadExecutor();

    private IndexedDbWalRepair() {}

    static final String TEMP = "worthit-wal-repair.tmp";

    static boolean repairBeforeWebView(Context context) {
        return visit(context.getDataDir(), new Disk());
    }

    static void syncLogsAsync(Context context) {
        File data = context.getDataDir();
        WRITER.execute(() -> visit(data, null));
    }

    static class Disk {
        void write(FileOutputStream out, byte[] bytes, int count) throws IOException {
            out.write(bytes, 0, count);
        }

        void flush(FileOutputStream out) throws IOException {
            out.getChannel().force(true);
        }

        void replace(File temp, File log) throws IOException {
            try {
                Os.rename(temp.getPath(), log.getPath());
            } catch (ErrnoException e) {
                throw new IOException(e);
            }
        }

        void sync(File db) throws IOException {
            syncDirectory(db);
        }
    }

    // Never load the app into a WebView which could silently discard unreachable writes.
    static boolean visit(File data, Disk repair) {
        try {
            File profile = new File(data.getCanonicalFile(), "app_webview/Default");
            scan(new File(profile, "IndexedDB"), repair);
            File storage = new File(profile, "WebStorage");
            if (local(storage)) {
                for (File bucket : children(storage)) scan(new File(bucket, "IndexedDB"), repair);
            }
            return true;
        } catch (IOException | OverlappingFileLockException | SecurityException ignored) {
            return false;
        }
    }

    private static File[] children(File dir) throws IOException {
        File[] files = dir.listFiles();
        if (files == null) throw new IOException();
        return files;
    }

    private static boolean local(File path) throws IOException {
        return path.exists() && path.equals(path.getCanonicalFile());
    }

    private static boolean regular(File file) throws IOException {
        return local(file) && file.isFile();
    }

    private static void scan(File root, Disk repair) throws IOException {
        if (!local(root)) return;
        for (File db : children(root)) {
            if (!db.getName().equals("https_localhost_0.indexeddb.leveldb") ||
                !local(db) || !db.isDirectory()) continue;
            if (repair == null) {
                for (File log : children(db)) {
                    if (!isLog(log)) continue;
                    try (FileInputStream in = new FileInputStream(log)) {
                        in.getFD().sync();
                    } catch (IOException ignored) {
                        // A live log can rotate.
                    }
                }
                continue;
            }
            File lock = new File(db, "LOCK");
            if (!regular(lock)) {
                for (File log : children(db)) if (isLog(log)) throw new IOException();
                continue;
            }
            try (RandomAccessFile file = new RandomAccessFile(lock, "rw");
                 FileLock held = file.getChannel().tryLock()) {
                if (held == null) throw new IOException();
                File temp = new File(db, TEMP);
                if (temp.exists() && (!regular(temp) || !temp.delete())) throw new IOException();
                for (File log : children(db)) {
                    if (!isLog(log)) continue;
                    verifyManifest(db);
                    repairLog(log, temp, repair);
                }
            }
        }
    }

    private static boolean isLog(File file) throws IOException {
        return file.getName().matches("[0-9]+[.]log") && regular(file);
    }

    private static void verifyManifest(File db) throws IOException {
        File current = new File(db, "CURRENT");
        if (!regular(current) || current.length() > 64) throw new IOException();
        try (RandomAccessFile in = new RandomAccessFile(current, "r")) {
            byte[] bytes = new byte[(int) in.length()];
            in.readFully(bytes);
            String name = new String(bytes, StandardCharsets.US_ASCII);
            if (!name.matches("MANIFEST-[0-9]+\n") ||
                !regular(new File(db, name.trim()))) throw new IOException();
        }
    }

    private static void repairLog(File log, File temp, Disk disk) throws IOException {
        try (RandomAccessFile in = new RandomAccessFile(log, "r")) {
            long size = in.length();
            long end = validLength(in, size);
            if (end == size) return;
            if (end == 0) throw new IOException();
            byte[] bytes = new byte[BLOCK];
            in.seek(end);
            for (int n; (n = in.read(bytes)) != -1;) {
                for (int i = 0; i < n; i++) if (bytes[i] != 0) throw new IOException();
            }
            if (!temp.createNewFile()) throw new IOException();
            try {
                in.seek(0);
                try (FileOutputStream out = new FileOutputStream(temp)) {
                    for (long left = end; left > 0;) {
                        int count = (int) Math.min(left, BLOCK);
                        in.readFully(bytes, 0, count);
                        disk.write(out, bytes, count);
                        left -= count;
                    }
                    if (out.getChannel().size() != end) throw new IOException();
                    disk.flush(out);
                }
                if (log.length() != size) throw new IOException();
                disk.replace(temp, log);
                disk.sync(log.getParentFile());
            } finally {
                if (temp.exists() && !temp.delete()) throw new IOException();
            }
        }
    }

    private static void syncDirectory(File directory) throws IOException {
        try {
            FileDescriptor fd = Os.open(directory.getPath(), OsConstants.O_RDONLY, 0);
            try {
                Os.fsync(fd);
            } finally {
                Os.close(fd);
            }
        } catch (ErrnoException e) {
            throw new IOException(e);
        }
    }

    // Track logical records, not just physical fragments. Never retain a partial batch.
    private static long validLength(RandomAccessFile file, long size) throws IOException {
        byte[] block = new byte[BLOCK];
        long complete = 0, payload = 0;
        boolean fragmented = false;
        for (long base = 0; base < size; base += BLOCK) {
            int limit = (int) Math.min(BLOCK, size - base);
            file.readFully(block, 0, limit);
            int pos = 0;
            while (pos < limit) {
                if (BLOCK - pos < HEADER) {
                    while (pos < limit) if (block[pos++] != 0) return complete;
                    break;
                }
                if (limit - pos < HEADER) return complete;
                int stored = (block[pos] & 255) | ((block[pos + 1] & 255) << 8)
                    | ((block[pos + 2] & 255) << 16) | (block[pos + 3] << 24);
                int length = (block[pos + 4] & 255) | ((block[pos + 5] & 255) << 8);
                int type = block[pos + 6] & 255;
                if (fragmented ? type != MIDDLE && type != LAST : type != FULL && type != FIRST)
                    return complete;
                int end = pos + HEADER + length;
                if (end > limit || maskedCrc(block, pos + 6, end) != stored) return complete;
                payload += length;
                if ((type == FIRST || type == MIDDLE) && end != BLOCK) return complete;
                fragmented = type == FIRST || type == MIDDLE;
                if (!fragmented) {
                    if (payload < 12) return complete;
                    complete = base + end;
                    payload = 0;
                }
                pos = end;
            }
        }
        return fragmented ? complete : size;
    }

    // CRC32C (Castagnoli), including the type byte. java.util.zip.CRC32 uses IEEE.
    private static int[] crcTable() {
        int[] table = new int[256];
        for (int i = 0; i < table.length; i++) {
            int c = i;
            for (int bit = 0; bit < 8; bit++) {
                c = (c >>> 1) ^ ((c & 1) == 0 ? 0 : 0x82f63b78);
            }
            table[i] = c;
        }
        return table;
    }

    private static int maskedCrc(byte[] block, int start, int end) {
        int c = -1;
        for (int i = start; i < end; i++) c = CRC[(c ^ block[i]) & 255] ^ (c >>> 8);
        return Integer.rotateRight(~c, 15) + 0xa282ead8;
    }
}
