package top.deardeer.worthit;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WindowTheme")
public class WindowTheme extends Plugin {
    @PluginMethod
    public void apply(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            String mode = call.getString("mode", "dark");
            boolean light = activity.appearance(mode);
            if (call.getBoolean("confirmed", false)) {
                activity.getPreferences(0).edit().putString("appearance", mode).apply();
            }
            call.resolve(new JSObject().put("light", light).put("gestureBottom", activity.refreshGestureInset()));
        });
    }
}
