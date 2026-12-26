package top.deardeer.worthit;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(android.os.Bundle state) {
        registerPlugin(BackupFile.class);
        super.onCreate(state);
        bridge.getWebView().setBackgroundColor(0xfff7f4ec);
    }
}
