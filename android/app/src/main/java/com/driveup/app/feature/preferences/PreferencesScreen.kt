package com.driveup.app.feature.preferences

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.driveup.app.Pref
import kotlin.math.roundToInt

@Composable fun PreferencesScreen(pref:Pref,onChange:(Pref)->Unit,onSave:()->Unit,onLoad:()->Unit,busy:Boolean) {
    Column(verticalArrangement=Arrangement.spacedBy(8.dp)) {
        Text("어떤 운전 상황이 부담스러운가요?",style=MaterialTheme.typography.titleLarge)
        Text("0: 부담 없음 / 4: 매우 부담")
        Text("좌회전: ${pref.left}")
        Slider(value=pref.left.toFloat(),onValueChange={onChange(pref.copy(left=it.roundToInt()))},valueRange=0f..4f,steps=3,enabled=!busy)
        Text("유턴: ${pref.uturn}")
        Slider(value=pref.uturn.toFloat(),onValueChange={onChange(pref.copy(uturn=it.roundToInt()))},valueRange=0f..4f,steps=3,enabled=!busy)
        Text("혼잡: ${pref.traffic}")
        Slider(value=pref.traffic.toFloat(),onValueChange={onChange(pref.copy(traffic=it.roundToInt()))},valueRange=0f..4f,steps=3,enabled=!busy)
        Text("추가 허용시간: ${pref.minutes}분")
        Slider(value=pref.minutes.toFloat(),onValueChange={onChange(pref.copy(minutes=it.roundToInt()))},valueRange=0f..30f,steps=29,enabled=!busy)
        Text("추가시간은 빠른 경로의 20%와 위 설정 중 작은 값을 사용합니다. 초기 설계 기준입니다.")
        Row { Button(onClick=onSave,enabled=!busy) { Text("저장") }; Spacer(Modifier.width(8.dp)); OutlinedButton(onClick=onLoad,enabled=!busy) { Text("불러오기") } }
    }
}
