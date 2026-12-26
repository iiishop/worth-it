package top.deardeer.worthit;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "BackupFile")
public class BackupFile extends Plugin {
    // Never serialize plaintext photos and notes in Activity saved state.
    // If Android reclaims this process the user can start a new export.
    @Override
    protected android.os.Bundle saveInstanceState() {
        return null;
    }

    @PluginMethod
    public void save(PluginCall call) {
        Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/json")
            .putExtra(Intent.EXTRA_TITLE, call.getString("name"));
        try {
            startActivityForResult(call, create, "write");
        } catch (RuntimeException e) {
            call.reject("No document picker");
        }
    }

    @ActivityCallback
    private void write(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            call.reject("Missing document");
            return;
        }
        getBridge().execute(() -> {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                try (java.io.Writer writer = new java.io.OutputStreamWriter(out, StandardCharsets.UTF_8)) {
                    writer.write(call.getString("json"));
                }
            } catch (Exception e) {
                call.reject("Save failed");
                return;
            }
            call.resolve(new JSObject().put("saved", true));
        });
    }
}
