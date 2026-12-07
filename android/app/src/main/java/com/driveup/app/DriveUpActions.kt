package com.driveup.app

import androidx.compose.foundation.layout.RowScope
import androidx.compose.material3.Button
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color

private val actionFill = Color(0xFF2468CA)
private val actionInk = Color(0xFF194D96)
private val actionEdge = Color(0xFFCFD8E6)
private val palette = lightColorScheme(
    primary = actionFill, onPrimary = Color.White,
    primaryContainer = Color(0xFFEAF2FF), onPrimaryContainer = actionInk,
    secondaryContainer = Color(0xFFEAF2FF), onSecondaryContainer = actionInk,
    surface = Color.White, outline = actionEdge
)

// Buttons inherit the original outer Material theme; other surfaces keep the app palette.
private val LocalButtonScheme = staticCompositionLocalOf<ColorScheme?> { null }

@Composable
fun DriveUpTheme(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalButtonScheme provides MaterialTheme.colorScheme) {
        MaterialTheme(colorScheme = palette, content = content)
    }
}

@Composable
private fun ButtonTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = LocalButtonScheme.current ?: MaterialTheme.colorScheme, content = content)
}

@Composable
fun PrimaryAction(onClick: () -> Unit, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) {
    ButtonTheme { Button(onClick = onClick, enabled = enabled, content = content) }
}

@Composable
fun SecondaryAction(
    onClick: () -> Unit,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
    content: @Composable RowScope.() -> Unit
) {
    ButtonTheme { OutlinedButton(onClick = onClick, modifier = modifier, enabled = enabled, content = content) }
}

@Composable
fun TextAction(onClick: () -> Unit, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) {
    ButtonTheme { TextButton(onClick = onClick, enabled = enabled, content = content) }
}
