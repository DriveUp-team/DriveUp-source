package com.driveup.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import com.kakao.vectormap.label.LabelStyle
import kotlin.math.ceil

internal fun currentLocationMarker(density: Float, heading: Int? = null): LabelStyle {
    val haloRadius = 11f
    val bearingRadius = 24f
    val radius = if (heading == null) haloRadius else bearingRadius
    val side = ceil(radius * 2 * density).toInt()
    val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val center = side / 2f
    canvas.translate(center, center)
    canvas.scale(density, density)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    val blue = Color.rgb(26, 115, 232)

    if (heading != null) {
        paint.shader = RadialGradient(0f, 0f, bearingRadius, Color.argb(104, 26, 115, 232),
            Color.argb(18, 26, 115, 232), Shader.TileMode.CLAMP)
        canvas.drawArc(-bearingRadius, -bearingRadius, bearingRadius, bearingRadius,
            heading - 120f, 60f, true, paint)
        paint.shader = null
    }
    paint.color = Color.argb(46, 26, 115, 232)
    canvas.drawCircle(0f, 0f, haloRadius, paint)
    paint.color = Color.WHITE
    canvas.drawCircle(0f, 0f, 7f, paint)
    paint.color = blue
    canvas.drawCircle(0f, 0f, 5f, paint)
    return LabelStyle.from(bitmap).setApplyDpScale(false).setAnchorPoint(0.5f, 0.5f)
}
