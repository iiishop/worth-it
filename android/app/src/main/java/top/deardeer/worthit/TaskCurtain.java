package top.deardeer.worthit;

import android.graphics.Canvas;
import android.view.AttachedSurfaceControl;
import android.view.Surface;
import android.view.SurfaceControl;
import android.view.View;

/**
 * Live Recents can start scaling the last submitted buffer while the UI thread
 * is still drawing its cover. Prepare a solid compositor layer before reveal.
 * Only the visibility transaction needs to run when top ownership is lost.
 */
@android.annotation.TargetApi(33)
final class TaskCurtain {
    private final SurfaceControl layer;

    private TaskCurtain(SurfaceControl layer) {
        this.layer = layer;
    }

    static TaskCurtain prepare(View decor, int color) {
        AttachedSurfaceControl root = decor.getRootSurfaceControl();
        if (root == null || !decor.isHardwareAccelerated()) return null;
        SurfaceControl layer = null;
        try {
            layer = new SurfaceControl.Builder().setName("Task privacy")
                .setBufferSize(2, 2).setOpaque(true).setHidden(true).build();
            Surface surface = new Surface(layer);
            try {
                Canvas canvas = surface.lockCanvas(null);
                canvas.drawColor(color);
                surface.unlockCanvasAndPost(canvas);
            } finally {
                surface.release();
            }
            try (SurfaceControl.Transaction attach = root.buildReparentTransaction(layer)) {
                if (attach == null) {
                    layer.release();
                    return null;
                }
                attach.setLayer(layer, Integer.MAX_VALUE).setVisibility(layer, false).apply();
            }
            return new TaskCurtain(layer);
        } catch (RuntimeException unavailable) {
            if (layer != null) layer.release();
            // The opaque view and secure window still apply if allocation fails.
            return null;
        }
    }

    void show(View decor) {
        if (!layer.isValid()) return;
        try (SurfaceControl.Transaction t = new SurfaceControl.Transaction()) {
            t.setScale(layer, decor.getWidth() / 2f, decor.getHeight() / 2f)
                .setVisibility(layer, true).apply();
        }
    }

    void release() {
        if (!layer.isValid()) return;
        try (SurfaceControl.Transaction t = new SurfaceControl.Transaction()) {
            t.reparent(layer, null).apply();
        } finally {
            layer.release();
        }
    }
}
