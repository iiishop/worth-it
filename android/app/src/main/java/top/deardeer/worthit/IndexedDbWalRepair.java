package top.deardeer.worthit;

import android.content.Context;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.IOException;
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

    static void repairBeforeWebView(Context context) {
        visit(context.getDataDir(), IndexedDbWalRepair::syncDirectory);
    }

    static void syncLogsAsync(Context context) {
        File data = context.getDataDir();
        WRITER.execute(() -> visit(data, null));
    }

    interface DirectorySync {
        void sync(File directory) throws IOException;
    }

    // A missing directory sync callback selects read-only flushing, never repair.
    static void visit(File data, DirectorySync repair) {
        try {
            File profile = new File(data.getCanonicalFile(), "app_webview/Default");
            scan(new File(profile, "IndexedDB"), repair);
            File storage = new File(profile, "WebStorage");
            if (!local(storage)) return;
            File[] buckets = storage.listFiles();
            if (buckets != null) {
                for (File bucket : buckets) scan(new File(bucket, "IndexedDB"), repair);
            }
        } catch (IOException | SecurityException ignored) {
            // A storage error must not prevent launch or expose private paths in logs.
        }
    }

    private static boolean local(File path) throws IOException {
        return path.exists() && path.equals(path.getCanonicalFile());
    }

    private static void scan(File root, DirectorySync repair) throws IOException {
        if (!local(root)) return;
        File[] databases = root.listFiles((dir, name) -> name.endsWith(".indexeddb.leveldb"));
        if (databases == null) return;
        for (File db : databases) {
            try {
                if (!local(db) || !db.isDirectory()) continue;
                if (repair == null) {
                    logs(db, null);
                    continue;
                }
                File lock = new File(db, "LOCK");
                if (!local(lock) || !lock.isFile()) continue;
                try (RandomAccessFile file = new RandomAccessFile(lock, "rw");
                     FileLock held = file.getChannel().tryLock()) {
                    if (held != null) logs(db, repair);
                }
            } catch (IOException | OverlappingFileLockException | SecurityException ignored) {
                // Skip unavailable databases independently.
            }
        }
    }

    private static void logs(File db, DirectorySync repair) {
        File[] logs = db.listFiles((dir, name) -> name.matches("[0-9]+\\.log"));
        if (logs == null) return;
        for (File log : logs) {
            try {
                if (!local(log) || !log.isFile()) continue;
                if (repair == null) {
                    try (FileInputStream in = new FileInputStream(log)) {
                        in.getFD().sync();
                    }
                } else {
                    try (RandomAccessFile file = new RandomAccessFile(log, "rw")) {
                        long size = file.length();
                        long end = validLength(file, size);
                        if (end == size || file.length() != size) continue;
                        file.getChannel().truncate(end).force(true);
                        repair.sync(db);
                    }
                }
            } catch (IOException | SecurityException ignored) {
                // A failed read is not evidence of corruption. Live logs can also rotate.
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
        long complete = 0;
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
                fragmented = type == FIRST || type == MIDDLE;
                if (!fragmented) complete = base + end;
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
