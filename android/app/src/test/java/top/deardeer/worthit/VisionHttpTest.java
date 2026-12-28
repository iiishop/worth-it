package top.deardeer.worthit;

import static org.junit.Assert.*;
import java.io.IOException;
import okhttp3.Call;
import okhttp3.Response;
import okhttp3.mockwebserver.*;
import org.junit.Test;

public class VisionHttpTest {
    @Test public void isolatesCookiesRejectsRedirectsAndCancelsById() throws Exception {
        VisionHttpPlugin plugin = new VisionHttpPlugin();
        try (MockWebServer server = new MockWebServer()) {
            server.start(java.net.InetAddress.getByName("127.0.0.1"), 0);
            String address = "http://127.0.0.1:" + server.getPort() + "/v1/chat/completions";
            server.enqueue(new MockResponse().setResponseCode(307).addHeader("Location", "/other")
                .addHeader("Set-Cookie", "session=synthetic"));
            server.enqueue(new MockResponse().setResponseCode(429).setBody("limited"));
            Call cancelled = plugin.prepare("a", address, "Bearer synthetic", "{}");
            Call active = plugin.prepare("b", address, "Bearer synthetic", "{}");
            plugin.abort("a");
            assertThrows(IOException.class, cancelled::execute);
            try (Response response = active.execute()) {
                assertEquals(307, response.code());
            }
            assertEquals("Bearer synthetic", server.takeRequest().getHeader("Authorization"));
            try (Response response = plugin.prepare("c", address, "Bearer synthetic", "{}").execute()) {
                assertEquals(429, response.code());
                assertEquals("limited", response.body().string());
            }
            assertNull(server.takeRequest().getHeader("Cookie"));
            assertEquals(2, server.getRequestCount());
        }
    }

    @Test public void validatesTargetsAgain() {
        VisionHttpPlugin plugin = new VisionHttpPlugin();
        for (String address : new String[]{"http://example.org", "http://10.example.org",
                "http://172.32.0.1", "http://10.0.0.256", "https://key@example.org",
                "https://example.org/?secret", "https://example.org/#test"}) {
            assertThrows(IllegalArgumentException.class, () -> plugin.prepare("id", address, "value", "{}"));
        }
        for (String address : new String[]{"https://example.org", "http://10.0.2.2", "http://127.0.0.1",
                "http://192.168.1.2", "http://172.16.1.1", "http://[::1]"}) {
            plugin.prepare(address, address, "value", "{}");
            plugin.abort(address);
        }
    }
}
