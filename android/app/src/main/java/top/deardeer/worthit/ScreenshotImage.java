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
    private final int orientation;
    final int width, height;

    private ScreenshotImage(Bitmap bitmap, int width, int height, byte[] source, String mime, int orientation) {
        this.source = source;
        this.mime = mime;
        this.orientation = orientation;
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
                !dataUrl.substring(0, comma).matches("data:image/(jpeg|png|webp|gif|heif|heic|avif|bmp);base64")) {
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
            ? new ScreenshotImage(bitmap, h, w, bytes, options.outMimeType, orientation) : new ScreenshotImage(bitmap, w, h, bytes, options.outMimeType, orientation);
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

    interface Visitor {
        void accept(Bitmap part, OcrTiles.Strip strip) throws Exception;
    }

    void visit(Visitor visitor) throws Exception {
        // Keep ordinary photos on the bounded full-frame path.
        if (height <= width * 2 || width > 4096 || height == bitmap.getHeight()) {
            visitor.accept(bitmap, new OcrTiles.Strip(0, height, 0, height));
            return;
        }
        android.graphics.BitmapRegionDecoder decoder =
            android.graphics.BitmapRegionDecoder.newInstance(source, 0, source.length, false);
        if (decoder == null) throw new IOException();
        try {
            for (OcrTiles.Strip strip : OcrTiles.strips(width, height)) {
                boolean reverse = orientation == 3 || orientation == 4 || orientation == 7 || orientation == 8;
                int a = reverse ? height - strip.end() : strip.start();
                int b = reverse ? height - strip.start() : strip.end();
                android.graphics.Rect rect = orientation >= 5 && orientation <= 8
                    ? new android.graphics.Rect(a, 0, b, width) : new android.graphics.Rect(0, a, width, b);
                Bitmap tile = decoder.decodeRegion(rect, null);
                if (tile == null) throw new IOException();
                tile = orient(tile, orientation);
                try {
                    visitor.accept(tile, strip);
                } finally {
                    tile.recycle();
                }
            }
        } finally {
            decoder.recycle();
        }
    }
}
