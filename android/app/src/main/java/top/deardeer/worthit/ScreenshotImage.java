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
    private static final int MAX_BYTES = 12 * 1024 * 1024;
    final Bitmap bitmap;
    final int width, height;

    private ScreenshotImage(Bitmap bitmap, int width, int height) {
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

    static ScreenshotImage read(Context context, Uri uri, String dataUrl) throws IOException {
        if ((uri == null) == (dataUrl == null)) throw new IOException();
        byte[] bytes;
        if (uri != null) {
            if (!"content".equals(uri.getScheme()) || uri.getHost() == null ||
                (context.getPackageName() + ".fileprovider").equalsIgnoreCase(uri.getHost())) {
                throw new IOException();
            }
            try (InputStream input = context.getContentResolver().openInputStream(uri)) {
                return read(input);
            }
        } else {
            int comma = dataUrl.indexOf(',');
            if (comma < 0 || comma > 40 || dataUrl.length() - comma - 1 > MAX_BYTES * 4 / 3 ||
                !dataUrl.substring(0, comma).matches("data:image/(jpeg|png|webp);base64")) {
                throw new IOException();
            }
            bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
        }

        return decode(bytes);
    }

    static ScreenshotImage read(InputStream input) throws IOException {
        if (input == null) throw new IOException();
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] chunk = new byte[16384];
        int count;
        while ((count = input.read(chunk)) > 0) {
            if (output.size() + count > MAX_BYTES) throw new IOException();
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
        return orientation >= 5 && orientation <= 8
            ? new ScreenshotImage(bitmap, h, w) : new ScreenshotImage(bitmap, w, h);
    }

    String cameraJpeg() throws IOException {
        int w = bitmap.getWidth(), h = bitmap.getHeight();
        float scale = 1440f / Math.max(w, h);
        if (scale >= 1) return jpeg();
        Bitmap small = Bitmap.createScaledBitmap(bitmap, Math.max(1, Math.round(w * scale)),
            Math.max(1, Math.round(h * scale)), true);
        try {
            return jpeg(small);
        } finally {
            small.recycle();
        }
    }

    String jpeg() throws IOException {
        return jpeg(bitmap);
    }

    private static String jpeg(Bitmap bitmap) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output) || output.size() > 3 * 1024 * 1024) {
            throw new IOException();
        }
        return "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
    }
}
