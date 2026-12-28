package top.deardeer.worthit;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.FileOutputStream;
import java.security.MessageDigest;
import java.nio.file.StandardCopyOption;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.channels.FileLock;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.zip.CRC32C;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class IndexedDbWalRepairTest {
    @Rule public TemporaryFolder temp = new TemporaryFolder();
    private static final String DB = "https_localhost_0.indexeddb.leveldb";
    private File profile, db, log;
    private int syncs;

    @Before public void setup() throws Exception {
        profile = temp.newFolder("app_webview", "Default");
        log = create("IndexedDB/" + DB);
        db = log.getParentFile();
    }

    private File create(String name) throws Exception {
        File dir = new File(profile, name);
        assertTrue(dir.mkdirs());
        assertTrue(new File(dir, "LOCK").createNewFile());
        Files.write(new File(dir, "CURRENT").toPath(), "MANIFEST-000001\n".getBytes());
        assertTrue(new File(dir, "MANIFEST-000001").createNewFile());
        return new File(dir, "000003.log");
    }

    // Independent JVM reference encoder. The Android reader must also work on API 24.
    private static byte[] record(int type, int length) {
        byte[] payload = new byte[length];
        Arrays.fill(payload, (byte) 0x96);
        return encode(type, payload);
    }

    private static byte[] encode(int type, byte[] payload) {
        int length = payload.length;
        CRC32C crc = new CRC32C();
        crc.update(type);
        crc.update(payload, 0, length);
        int masked = Integer.rotateLeft((int) crc.getValue(), 17) + 0xa282ead8;
        return ByteBuffer.allocate(7 + length).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(masked).putShort((short) length).put((byte) type).put(payload).array();
    }

    private static byte[] join(byte[]... pieces) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] part : pieces) out.write(part);
        return out.toByteArray();
    }

    private class Disk extends IndexedDbWalRepair.Disk {
        @Override void replace(File temp, File target) throws IOException {
            Files.move(temp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE);
        }
        @Override void sync(File dir) { syncs++; }
    }

    private boolean repair() {
        return IndexedDbWalRepair.visit(temp.getRoot(), new Disk());
    }

    private byte[] hash() throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(log.toPath()));
    }

    private void reject(byte[] bytes) throws Exception {
        Files.write(log.toPath(), bytes);
        byte[] original = hash();
        assertFalse(repair());
        assertArrayEquals(original, hash());
        assertArrayEquals(bytes, Files.readAllBytes(log.toPath()));
    }

    private void check(byte[] bytes, byte[] expected) throws Exception {
        Files.write(log.toPath(), bytes);
        long stamp = log.lastModified();
        syncs = 0;
        assertTrue(repair());
        assertArrayEquals(expected, Files.readAllBytes(log.toPath()));
        if (bytes.length == expected.length) assertEquals(stamp, log.lastModified());
        assertTrue(repair());
        assertEquals(bytes.length == expected.length ? 0 : 1, syncs);
    }

    @Test public void cleanAndFragmentedRecordsAreUntouched() throws Exception {
        byte[] full = record(1, 128);
        check(full, full);
        byte[] split = join(record(2, 32761), record(3, 32761), record(4, 98), full);
        check(split, split);
        byte[] boundary = join(record(1, 32754), record(2, 0), record(4, 12));
        check(boundary, boundary);
    }

    @Test public void onlyZeroTrailerIsPadding() throws Exception {
        for (int n = 1; n <= 6; n++) {
            byte[] first = record(1, 32761 - n);
            byte[] padded = join(first, new byte[n]);
            check(padded, padded);
            byte[] next = join(padded, record(1, 15));
            check(next, next);
            next[32767] = 1;
            reject(next);
        }
    }

    @Test public void tornCleanupAndUnreachableAppends() throws Exception {
        byte[] good = join(record(1, 32761), record(1, 4629));
        assertEquals(37404, good.length);
        check(join(good, new byte[82]), good);
        reject(join(good, new byte[82], encode(1, "WriteBatch__晚餐 ¥18".getBytes("UTF-8"))));
    }

    @Test public void badCrcAndShortHeaderOrBody() throws Exception {
        byte[] good = record(1, 19);
        byte[] bad = record(1, 19);
        bad[9] ^= 1;
        reject(join(good, bad));
        check(join(good, new byte[5]), good);
        reject(join(good, Arrays.copyOf(good, good.length - 1)));
        reject(join(good, record(1, 32761)));
    }

    @Test public void incompleteFragmentsArePreserved() throws Exception {
        byte[] good = record(1, 16);
        byte[] open = join(good, record(2, 32761 - good.length));
        reject(open);
        reject(join(open, record(3, 32761)));
        for (int invalid : new int[] {0, 3, 4, 5}) reject(join(good, record(invalid, 8)));
        for (int invalid : new int[] {1, 2}) reject(join(open, record(invalid, 8)));
    }

    @Test public void busyLockAndLiveFlushNeverTruncate() throws Exception {
        byte[] torn = join(record(1, 13), new byte[82]);
        Files.write(log.toPath(), torn);
        try (RandomAccessFile file = new RandomAccessFile(new File(db, "LOCK"), "rw");
             FileLock held = file.getChannel().lock()) {
            assertFalse(repair());
            assertTrue(held.isValid());
            assertArrayEquals(torn, Files.readAllBytes(log.toPath()));
        }
        IndexedDbWalRepair.visit(temp.getRoot(), null);
        assertArrayEquals(torn, Files.readAllBytes(log.toPath()));
        assertTrue(repair());
        assertEquals(20, log.length());
        try (RandomAccessFile file = new RandomAccessFile(new File(db, "LOCK"), "rw");
             FileLock held = file.getChannel().tryLock()) {
            assertNotNull(held);
        }
    }

    @Test public void restrictsScopeAndSkipsLinks() throws Exception {
        File bucket = create("WebStorage/1/IndexedDB/" + DB);
        File other = create("shared_proto_db");
        File sibling = create("IndexedDB/other.leveldb");
        File note = new File(db, "debug.log");
        File table = new File(db, "000003.ldb");
        for (File target : new File[] {bucket, other, sibling, note, table})
            Files.write(target.toPath(), join(record(1, 15), new byte[82]));
        Files.createSymbolicLink(log.toPath(), other.toPath());
        assertTrue(repair());
        assertEquals(22, bucket.length());
        for (File target : new File[] {other, sibling, note, table}) assertEquals(104, target.length());
    }

    @Test public void rejectsUnknownFormatAndMissingMetadata() throws Exception {
        reject(new byte[82]);
        reject(record(5, 50));
        reject(record(1, 11));
        reject(join(record(1, 12), record(1, 11)));
        byte[] torn = join(record(1, 50), new byte[82]);
        byte[] bad = torn.clone();
        bad[0] ^= 1;
        reject(bad);
        assertTrue(new File(db, "MANIFEST-000001").delete());
        reject(torn);
        Files.write(new File(db, "CURRENT").toPath(), "../MANIFEST-000001\n".getBytes());
        reject(torn);
        assertTrue(new File(db, "CURRENT").delete());
        reject(torn);
    }

    @Test public void interruptedWritesLeaveOriginalAndRetryCleansTemporaryFile() throws Exception {
        File tmp = new File(db, IndexedDbWalRepair.TEMP);
        byte[] good = record(1, 35);
        Files.write(log.toPath(), join(good, new byte[82]));
        byte[] original = hash();
        for (String error : new String[] {"write", "short", "flush", "rename"}) {
            Files.write(tmp.toPath(), new byte[4]);
            assertFalse(IndexedDbWalRepair.visit(temp.getRoot(), new Disk() {
                @Override void write(FileOutputStream out, byte[] bytes, int count) throws IOException {
                    if (error.equals("write")) throw new IOException("no space");
                    super.write(out, bytes, error.equals("short") ? count - 1 : count);
                }
                @Override void flush(FileOutputStream out) throws IOException {
                    if (error.equals("flush")) throw new IOException();
                    super.flush(out);
                }
                @Override void replace(File from, File to) throws IOException {
                    if (error.equals("rename")) throw new IOException();
                    super.replace(from, to);
                }
            }));
            assertFalse(tmp.exists());
            assertArrayEquals(original, hash());
        }
        assertTrue(repair());
        assertArrayEquals(good, Files.readAllBytes(log.toPath()));
    }
}
