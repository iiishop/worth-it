package top.deardeer.worthit;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ScreenPrivacy")
public class ScreenPrivacy extends Plugin {
    @PluginMethod
    public void protect(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            if (activity.protectCapture()) call.resolve();
            else call.reject("Window not active");
        });
    }

    @PluginMethod
    public void masked(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            activity.masked();
            call.resolve();
        });
    }
}
