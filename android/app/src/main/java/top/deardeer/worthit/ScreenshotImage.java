package top.deardeer.worthit;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.util.Base64;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

final class ScreenshotImage {
    static final class TooLarge extends IOException {}
    private static final int MAX_BYTES = 12 * 1024 * 1024;
    final Bitmap bitmap;
    private final byte[] source;
    private final String mime;
    final int width, height;

    private ScreenshotImage(Bitmap bitmap, int width, int height, byte[] source, String mime) {
        this.source = source;
        this.mime = mime;
        this.bitmap = bitmap;
        this.width = width;
        this.height = height;
    }

    static int sampleSize(int width, int height) throws IOException {
        if (width <= 0 || height <= 0 || Math.max(width, height) > 32768 ||
            (long) width * height > 64_000_000) throw new IOException();
        int sample = 1;
        while (Math.max(width, height) > 4096 * sample ||
               (long) width * height > 5_000_000L * sample * sample) sample *= 2;
        return sample;
    }

    static ScreenshotImage read(Context context, Uri uri) throws IOException {
        if (!"content".equals(uri.getScheme()) || uri.getHost() == null ||
            (context.getPackageName() + ".fileprovider").equalsIgnoreCase(uri.getHost())) {
            throw new IOException();
        }
        try (InputStream input = context.getContentResolver().openInputStream(uri)) {
            return read(input);
        }
    }

    static ScreenshotImage read(InputStream input) throws IOException {
        if (input == null) throw new IOException();
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] chunk = new byte[16384];
        int count;
        while ((count = input.read(chunk)) > 0) {
            if (output.size() + count > MAX_BYTES) throw new TooLarge();
            output.write(chunk, 0, count);
        }
        return decode(output.toByteArray());
    }

    private static ScreenshotImage decode(byte[] bytes) throws IOException {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        int w = options.outWidth, h = options.outHeight;
        options.inSampleSize = sampleSize(w, h);
        options.inJustDecodeBounds = false;
        int orientation = new ExifInterface(new ByteArrayInputStream(bytes))
            .getAttributeInt(ExifInterface.TAG_ORIENTATION, 1);
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (bitmap == null) throw new IOException();
        bitmap = orient(bitmap, orientation);
        return orientation >= 5 && orientation <= 8
            ? new ScreenshotImage(bitmap, h, w, bytes, options.outMimeType) : new ScreenshotImage(bitmap, w, h, bytes, options.outMimeType);
    }


    private static Bitmap orient(Bitmap bitmap, int orientation) {
        Matrix matrix = new Matrix();
        switch (orientation) {
            case 2 -> matrix.setScale(-1, 1);
            case 3 -> matrix.setRotate(180);
            case 4 -> matrix.setScale(1, -1);
            case 5 -> { matrix.setRotate(90); matrix.postScale(-1, 1); }
            case 6 -> matrix.setRotate(90);
            case 7 -> { matrix.setRotate(270); matrix.postScale(-1, 1); }
            case 8 -> matrix.setRotate(270);
        }
        if (!matrix.isIdentity()) {
            Bitmap rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
            if (rotated != bitmap) bitmap.recycle();
            bitmap = rotated;
        }
        return bitmap;
    }

    String dataUrl() throws IOException {
        if (mime == null || !mime.matches("image/(jpeg|png|webp|gif|heif|heic|avif|bmp)")) throw new IOException();
        return "data:" + mime + ";base64," + Base64.encodeToString(source, Base64.NO_WRAP);
    }

}
