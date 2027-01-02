package net.kdt.pojavlaunch.kotomarh;

import android.annotation.SuppressLint;
import android.graphics.Color;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.fragment.app.Fragment;

import net.kdt.pojavlaunch.BuildConfig;
import net.kdt.pojavlaunch.LauncherActivity;
import net.kdt.pojavlaunch.Tools;

/**
 * Root screen of the launcher: a responsive Kotomarh web UI rendered in a WebView
 * and connected to the native Pojav backend through {@link KotomarhBridge}.
 */
public class KotomarhHomeFragment extends Fragment {
    public static final String TAG = "ROOT";
    public static final String URL = "file:///android_asset/kotomarh/index.html";

    private WebView mWebView;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Nullable
    @Override
    public View onCreateView(@NonNull LayoutInflater inflater, @Nullable ViewGroup container, @Nullable Bundle savedInstanceState) {
        FrameLayout root = new FrameLayout(requireContext());
        root.setBackgroundColor(Color.parseColor("#0B0F14"));
        root.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        mWebView = new WebView(requireContext());
        mWebView.setBackgroundColor(Color.parseColor("#0B0F14"));
        mWebView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        mWebView.setVerticalScrollBarEnabled(false);
        mWebView.setHorizontalScrollBarEnabled(false);

        WebSettings settings = mWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(false);
        settings.setUseWideViewPort(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setTextZoom(100);
        settings.setMediaPlaybackRequiresUserGesture(false);

        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);

        if (getActivity() instanceof LauncherActivity) {
            mWebView.addJavascriptInterface(new KotomarhBridge((LauncherActivity) getActivity()), "Kotomarh");
        }

        mWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl() != null ? request.getUrl().toString() : "";
                if (url.startsWith("file:///android_asset/kotomarh/")) return false;
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    Tools.openURL(requireActivity(), url);
                    return true;
                }
                return true;
            }
        });

        mWebView.setWebChromeClient(new WebChromeClient() {
            // The web UI never uses blocking native dialogs; ignore them to avoid freezes.
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                result.confirm();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                result.confirm();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                result.cancel();
                return true;
            }
        });

        root.addView(mWebView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (savedInstanceState == null && mWebView != null) {
            mWebView.loadUrl(URL);
        } else if (mWebView != null) {
            mWebView.restoreState(savedInstanceState);
            if (mWebView.getUrl() == null) mWebView.loadUrl(URL);
        }
        return root;
    }

    @Override
    public void onResume() {
        super.onResume();
        if (mWebView != null) mWebView.onResume();
        refreshFromNative();
    }

    @Override
    public void onPause() {
        if (mWebView != null) mWebView.onPause();
        super.onPause();
    }

    @Override
    public void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        if (mWebView != null) mWebView.saveState(outState);
    }

    @Override
    public void onDestroyView() {
        if (mWebView != null) {
            mWebView.removeJavascriptInterface("Kotomarh");
            mWebView.stopLoading();
            mWebView.destroy();
            mWebView = null;
        }
        super.onDestroyView();
    }

    /** Called from native code (e.g. after returning from a Pojav screen). */
    public void refreshFromNative() {
        if (mWebView == null) return;
        mWebView.post(() -> {
            if (mWebView != null) {
                mWebView.evaluateJavascript(
                        "(function(){try{if(window.kotomarhOnResume)window.kotomarhOnResume();}catch(e){}})();", null);
            }
        });
    }

    /** Evaluates a JS snippet in the web UI on the UI thread. */
    public void evalJs(final String js) {
        if (mWebView == null || js == null) return;
        mWebView.post(() -> {
            if (mWebView != null) mWebView.evaluateJavascript(js, null);
        });
    }

    /** Shows a small native toast through the web UI's toast helper. */
    public void toast(String message) {
        if (mWebView == null || message == null) return;
        String escaped = message.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "");
        mWebView.post(() -> {
            if (mWebView != null) {
                mWebView.evaluateJavascript(
                        "(function(){try{if(window.kotomarhToast)window.kotomarhToast('" + escaped + "');}catch(e){}})();", null);
            }
        });
    }

    /** Navigates the web UI to a page (home/versions/mods/packs/accounts/settings). */
    public void navigate(String page) {
        if (mWebView == null || page == null) return;
        String escaped = page.replace("'", "");
        mWebView.post(() -> {
            if (mWebView != null) {
                mWebView.evaluateJavascript(
                        "(function(){try{if(window.kotomarhNavigate)window.kotomarhNavigate('" + escaped + "');}catch(e){}})();", null);
            }
        });
    }
}
