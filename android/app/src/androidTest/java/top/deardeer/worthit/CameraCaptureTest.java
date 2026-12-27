package top.deardeer.worthit;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assume.assumeTrue;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.provider.MediaStore;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;

public class CameraCaptureTest {
    @Test
    public void imageCaptureIsVisibleToTheApp() {
        // Match Capacitor's preflight from the app UID, not the shell UID.
        PackageManager packages = InstrumentationRegistry.getInstrumentation()
            .getTargetContext().getPackageManager();
        assumeTrue(packages.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY));
        Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        assertNotNull("Camera unavailable to WebView capture", capture.resolveActivity(packages));
    }
}
