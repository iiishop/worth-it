package top.deardeer.worthit;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import okhttp3.*;

@CapacitorPlugin(name = "VisionHttp")
public final class VisionHttpPlugin extends Plugin {
    private final ConcurrentHashMap<String, Call> pending = new ConcurrentHashMap<>();
    private final OkHttpClient client = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .cookieJar(CookieJar.NO_COOKIES).callTimeout(60, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS).build();

    private static boolean local(String host) {
        if (host.equals("localhost") || host.equals("::1")) return true;
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return false;
        }
        int a = Integer.parseInt(parts[0]), b = Integer.parseInt(parts[1]);
        return a == 127 || a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168);
    }

    Call prepare(String id, String address, String authorization, String body) {
        HttpUrl url = HttpUrl.get(address);
        if (id.isEmpty() || !url.username().isEmpty() || !url.password().isEmpty()
                || url.query() != null || url.fragment() != null || address.contains("\\")
                || (!url.isHttps() && !local(url.host()))) throw new IllegalArgumentException();
        Request request = new Request.Builder().url(url).header("Authorization", authorization)
            .post(RequestBody.create(body, MediaType.get("application/json"))).build();
        Call call = client.newCall(request);
        if (pending.putIfAbsent(id, call) != null) throw new IllegalArgumentException();
        return call;
    }

    @PluginMethod
    public void request(PluginCall result) {
        String id = result.getString("requestId");
        try {
            Call call = prepare(id, result.getString("url"),
                result.getObject("headers").getString("Authorization"), result.getString("body"));
            call.enqueue(new Callback() {
                @Override public void onFailure(Call call, IOException failure) {
                    pending.remove(id, call);
                    result.reject("Request failed", failure instanceof InterruptedIOException
                        ? "VISION_TIMEOUT" : "VISION_NETWORK");
                }
                @Override public void onResponse(Call call, Response response) {
                    try (response) {
                        ResponseBody body = response.body();
                        if (body == null || body.source().request(4 * 1024 * 1024 + 1)) throw new IOException();
                        result.resolve(new JSObject().put("status", response.code()).put("body", body.string()));
                    } catch (IOException failure) {
                        onFailure(call, failure);
                    } finally {
                        pending.remove(id, call);
                    }
                }
            });
        } catch (RuntimeException invalid) {
            result.reject("Invalid request", "VISION_INVALID_INPUT");
        }
    }

    void abort(String id) {
        Call call = pending.remove(id);
        if (call != null) call.cancel();
    }

    @PluginMethod
    public void cancel(PluginCall result) {
        abort(result.getString("requestId", ""));
        result.resolve();
    }

    @Override protected void handleOnDestroy() {
        pending.values().forEach(Call::cancel);
        pending.clear();
    }
}
