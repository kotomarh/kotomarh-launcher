package net.kdt.pojavlaunch.kotomarh;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.hardware.Camera;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.NotFoundException;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.qrcode.QRCodeReader;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;

import java.util.List;

/**
 * Simple QR scanner used to link a Kotomarh account from the PC launcher.
 * Uses the legacy Camera API + ZXing core; returns the decoded text in the
 * "payload" extra (or an "error" extra on failure).
 */
public class KotomarhQrScanActivity extends Activity implements SurfaceHolder.Callback {
    private static final int REQ_CAMERA = 4201;

    private SurfaceView mPreview;
    private SurfaceHolder mHolder;
    private Camera mCamera;
    private HandlerThread mDecodeThread;
    private Handler mDecodeHandler;
    private volatile boolean mDecoding = false;
    private volatile boolean mDone = false;
    private volatile boolean mSurfaceReady = false;
    private int mPreviewWidth = 0;
    private int mPreviewHeight = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        mPreview = new SurfaceView(this);
        mPreview.getHolder().addCallback(this);
        root.addView(mPreview, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER_HORIZONTAL);
        overlay.setPadding(dp(20), dp(36), dp(20), dp(24));
        overlay.setBackgroundColor(Color.argb(150, 0, 0, 0));

        TextView title = new TextView(this);
        title.setText("Сканирование QR-кода Kotomarh");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        title.setGravity(Gravity.CENTER);
        overlay.addView(title);

        TextView hint = new TextView(this);
        hint.setText("Откройте на ПК: Друзья → «Показать QR для телефона» и наведите камеру на код");
        hint.setTextColor(Color.rgb(200, 210, 220));
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, dp(8), 0, dp(16));
        overlay.addView(hint);

        Button cancel = new Button(this);
        cancel.setText("Отмена");
        cancel.setOnClickListener(v -> finishWithError("Сканирование отменено"));
        overlay.addView(cancel);

        FrameLayout.LayoutParams olp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        olp.gravity = Gravity.TOP;
        root.addView(overlay, olp);

        setContentView(root);

        mDecodeThread = new HandlerThread("KotomarhQrDecode");
        mDecodeThread.start();
        mDecodeHandler = new Handler(mDecodeThread.getLooper());

        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
        }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA) {
            if (grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                if (mSurfaceReady) openCameraAndPreview();
            } else {
                finishWithError("Нет разрешения на камеру. Разрешите камеру в настройках приложения или войдите по логину и паролю.");
            }
        }
    }

    private void openCameraAndPreview() {
        if (mCamera != null || mDone) return;
        try {
            mCamera = Camera.open();
            if (mCamera == null) {
                finishWithError("Камера недоступна");
                return;
            }
            Camera.Parameters params = mCamera.getParameters();
            try {
                List<Camera.Size> sizes = params.getSupportedPreviewSizes();
                Camera.Size best = null;
                if (sizes != null) {
                    for (Camera.Size s : sizes) {
                        if (s.width == 1280 && s.height == 720) { best = s; break; }
                    }
                    if (best == null) {
                        int bestScore = Integer.MAX_VALUE;
                        for (Camera.Size s : sizes) {
                            int score = Math.abs(s.width - 960) + Math.abs(s.height - 540);
                            if (score < bestScore) { bestScore = score; best = s; }
                        }
                    }
                }
                if (best != null) {
                    params.setPreviewSize(best.width, best.height);
                    mPreviewWidth = best.width;
                    mPreviewHeight = best.height;
                }
            } catch (Throwable ignored) {}
            try {
                if (Build.VERSION.SDK_INT >= 14) {
                    params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
                }
            } catch (Throwable ignored) {}
            mCamera.setParameters(params);
            try {
                Camera.CameraInfo info = new Camera.CameraInfo();
                Camera.getCameraInfo(0, info);
                int rotation = info.orientation;
                mCamera.setDisplayOrientation(rotation);
            } catch (Throwable ignored) {}
            mCamera.setPreviewDisplay(mHolder);
            mCamera.setPreviewCallback(new Camera.PreviewCallback() {
                @Override
                public void onPreviewFrame(final byte[] data, Camera camera) {
                    if (data == null || mDone || mDecoding) return;
                    Camera.Size sz = camera.getParameters().getPreviewSize();
                    final int w = sz.width;
                    final int h = sz.height;
                    mDecoding = true;
                    mDecodeHandler.post(() -> {
                        try {
                            if (!mDone) decodeFrame(data, w, h);
                        } finally {
                            mDecoding = false;
                        }
                    });
                }
            });
            mCamera.startPreview();
        } catch (Throwable t) {
            releaseCamera();
            finishWithError("Не удалось открыть камеру: " + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
        }
    }

    private void decodeFrame(byte[] data, int width, int height) {
        try {
            PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(
                    data, width, height, 0, 0, width, height, false);
            BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(source));
            Result result = new QRCodeReader().decode(bitmap);
            String text = result == null ? null : result.getText();
            if (text != null && !text.trim().isEmpty()) {
                runOnUiThread(() -> finishWithPayload(text));
            }
        } catch (NotFoundException | com.google.zxing.ChecksumException | com.google.zxing.FormatException ignored) {
            // keep scanning
        } catch (Throwable ignored) {
        }
    }

    private void finishWithPayload(String payload) {
        if (mDone) return;
        mDone = true;
        releaseCamera();
        Intent out = new Intent();
        out.putExtra("payload", payload);
        setResult(RESULT_OK, out);
        finish();
    }

    private void finishWithError(String error) {
        if (mDone) return;
        mDone = true;
        releaseCamera();
        Intent out = new Intent();
        out.putExtra("error", error);
        setResult(RESULT_CANCELED, out);
        finish();
    }

    private void releaseCamera() {
        if (mCamera != null) {
            try { mCamera.setPreviewCallback(null); } catch (Throwable ignored) {}
            try { mCamera.stopPreview(); } catch (Throwable ignored) {}
            try { mCamera.release(); } catch (Throwable ignored) {}
            mCamera = null;
        }
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        mHolder = holder;
        mSurfaceReady = true;
        if (Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            openCameraAndPreview();
        }
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        mHolder = holder;
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        mSurfaceReady = false;
        releaseCamera();
    }

    @Override
    protected void onPause() {
        super.onPause();
        releaseCamera();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        mDone = true;
        releaseCamera();
        if (mDecodeThread != null) {
            try { mDecodeThread.quitSafely(); } catch (Throwable ignored) {}
            mDecodeThread = null;
        }
    }
}
