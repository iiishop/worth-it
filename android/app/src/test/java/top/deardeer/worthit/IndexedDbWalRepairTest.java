package top.deardeer.worthit;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.io.File;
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
        return new File(dir, "000003.log");
    }

    // Independent JVM reference encoder. The Android reader must also work on API 24.
    private static byte[] record(int type, int length) {
        byte[] payload = new byte[length];
        Arrays.fill(payload, (byte) 0x96);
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

    private void repair() {
        IndexedDbWalRepair.visit(temp.getRoot(), dir -> {
            assertEquals(db, dir);
            syncs++;
        });
    }

    private void check(byte[] bytes, byte[] expected) throws Exception {
        Files.write(log.toPath(), bytes);
        long stamp = log.lastModified();
        syncs = 0;
        repair();
        assertArrayEquals(expected, Files.readAllBytes(log.toPath()));
        if (bytes.length == expected.length) assertEquals(stamp, log.lastModified());
        repair();
        assertEquals(bytes.length == expected.length ? 0 : 1, syncs);
    }

    @Test public void cleanAndFragmentedRecordsAreUntouched() throws Exception {
        byte[] full = record(1, 128);
        check(full, full);
        byte[] split = join(record(2, 32761), record(3, 32761), record(4, 98), full);
        check(split, split);
        byte[] boundary = join(record(1, 32754), record(2, 0), record(4, 1));
        check(boundary, boundary);
    }

    @Test public void onlyZeroTrailerIsPadding() throws Exception {
        for (int n = 1; n <= 6; n++) {
            byte[] first = record(1, 32761 - n);
            byte[] padded = join(first, new byte[n]);
            check(padded, padded);
            byte[] next = join(padded, record(1, 5));
            check(next, next);
            next[32767] = 1;
            check(next, first);
        }
    }

    @Test public void tornCleanupAndUnreachableAppends() throws Exception {
        byte[] good = join(record(1, 32761), record(1, 4629));
        assertEquals(37404, good.length);
        check(join(good, new byte[82]), good);
        check(join(good, new byte[82], record(1, 100)), good);
    }

    @Test public void badCrcAndShortHeaderOrBody() throws Exception {
        byte[] good = record(1, 9);
        byte[] bad = record(1, 19);
        bad[9] ^= 1;
        check(join(good, bad), good);
        check(join(good, new byte[5]), good);
        check(join(good, Arrays.copyOf(good, good.length - 1)), good);
        check(join(good, record(1, 32761)), good);
    }

    @Test public void fragmentsRollBackAsOneBatch() throws Exception {
        byte[] good = record(1, 6);
        byte[] open = join(good, record(2, 32761 - good.length));
        check(open, good);
        check(join(open, record(3, 32761)), good);
        for (int invalid : new int[] {0, 3, 4, 5}) check(join(good, record(invalid, 8)), good);
        for (int invalid : new int[] {1, 2}) check(join(open, record(invalid, 8)), good);
    }

    @Test public void busyLockAndLiveFlushNeverTruncate() throws Exception {
        byte[] torn = new byte[82];
        Files.write(log.toPath(), torn);
        try (RandomAccessFile file = new RandomAccessFile(new File(db, "LOCK"), "rw");
             FileLock held = file.getChannel().lock()) {
            repair();
            assertTrue(held.isValid());
            assertEquals(82, log.length());
        }
        IndexedDbWalRepair.visit(temp.getRoot(), null);
        assertEquals(82, log.length());
        repair();
        assertEquals(0, log.length());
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
            Files.write(target.toPath(), new byte[82]);
        Files.createSymbolicLink(log.toPath(), other.toPath());
        IndexedDbWalRepair.visit(temp.getRoot(), dir -> assertEquals(bucket.getParentFile(), dir));
        assertEquals(0, bucket.length());
        for (File target : new File[] {other, sibling, note, table}) assertEquals(82, target.length());
    }
}
