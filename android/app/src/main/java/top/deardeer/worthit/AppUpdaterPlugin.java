package top.deardeer.worthit;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import okhttp3.OkHttpClient;

@CapacitorPlugin(name = "AppUpdater")
public final class AppUpdaterPlugin extends Plugin {
    // Serialize access to cache/updates across bridge recreation. Network lanes run separately.
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final OkHttpClient HTTP = new OkHttpClient();
    private ApkDownload current;
    private boolean busy;

    @PluginMethod
    public void getInstalledVersion(PluginCall call) {
        Context context = getContext();
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            call.resolve(new JSObject().put("versionName", info.versionName)
                .put("versionCode", PackageInfoCompat.getLongVersionCode(info)));
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("无法读取安装版本");
        }
    }

    private void progress(ApkDownload.Progress p) {
        notifyListeners("downloadProgress", new JSObject()
            .put("downloadedBytes", p.downloadedBytes).put("totalBytes", p.totalBytes)
            .put("percent", p.percent).put("speedBytesPerSec", p.speedBytesPerSec)
            .put("activeLanes", p.activeLanes).put("peakLanes", p.peakLanes)
            .put("fellBack", p.fellBack));
    }

    @PluginMethod
    public synchronized void downloadApk(PluginCall call) {
        if (busy) {
            call.reject("更新任务进行中");
            return;
        }
        ApkDownload job = new ApkDownload(new File(getContext().getCacheDir(), "updates"), HTTP, this::progress);
        current = job;
        busy = true;
        IO.execute(() -> {
            try {
                File file = job.run(call.getString("url"), call.getString("fileName"),
                    call.getString("expectedSha256"), call.getInt("lanes", ApkDownload.DEFAULT_LANES));
                synchronized (this) {
                    busy = false;
                    if (current == job) call.resolve(new JSObject().put("filePath", file.getAbsolutePath()));
                    else call.reject("已取消下载");
                }
            } catch (Exception e) {
                synchronized (this) {
                    busy = false;
                    call.reject(current == job ? "下载或 SHA-256 校验失败" : "已取消下载");
                    current = null;
                }
            }
        });
    }

    private synchronized void invalidate() {
        if (current != null) current.cancel();
        current = null;
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        invalidate();
        // Acknowledge only after the writer has closed and removed the partial file.
        IO.execute(call::resolve);
    }

    @Override protected void handleOnDestroy() {
        invalidate();
        super.handleOnDestroy();
    }

    private boolean allowed() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O
            || getContext().getPackageManager().canRequestPackageInstalls();
    }

    @PluginMethod
    public void canInstallPackages(PluginCall call) {
        call.resolve(new JSObject().put("allowed", allowed()));
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())));
            }
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("无法打开安装权限设置");
        }
    }

    @PluginMethod
    public synchronized void installApk(PluginCall call) {
        ApkDownload job = current;
        if (busy || job == null) {
            call.reject("请先下载并校验更新");
            return;
        }
        busy = true;
        IO.execute(() -> {
            try {
                File file = job.verified(call.getString("filePath"));
                Context context = getContext();
                PackageInfo apk = context.getPackageManager().getPackageArchiveInfo(file.getPath(), 0);
                if (apk == null || !context.getPackageName().equals(apk.packageName)) {
                    call.reject("安装包与当前应用不匹配");
                    return;
                }
                synchronized (this) {
                    if (job != current) {
                        call.reject("更新已失效");
                        return;
                    }
                    boolean permission = !allowed();
                    if (!permission) {
                        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".updates", file);
                        getActivity().startActivity(new Intent(Intent.ACTION_VIEW)
                            .setDataAndType(uri, "application/vnd.android.package-archive")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                    }
                    call.resolve(new JSObject().put("needsPermission", permission));
                }
            } catch (Exception e) {
                call.reject("更新校验或安装器启动失败");
            } finally {
                synchronized (this) { busy = false; }
            }
        });
    }
}
