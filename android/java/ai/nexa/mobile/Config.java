package ai.nexa.mobile;
public final class Config {
    public static final String APP_URL = "https://orders-facial-leather-pregnant.trycloudflare.com";
    public static boolean hostMatches(android.net.Uri u) {
        try { String h = u.getHost(); return h != null && APP_URL.contains(h); }
        catch (Exception e) { return false; }
    }
}
