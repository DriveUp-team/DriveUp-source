package com.driveup.app.feature.growth

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable fun GrowthScreen(g:JSONObject?,refresh:()->Unit,busy:Boolean) {
    Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
        Text("내 이용 기록",style=MaterialTheme.typography.titleLarge)
        if(g==null) Text("서버에서 기록을 불러오세요.")
        else {
            Text("Lv. ${g.getInt("level")} / ${g.getInt("xp")} XP",style=MaterialTheme.typography.headlineMedium)
            Text("아바타 단계: ${g.getString("avatar_stage")} (이미지는 추후 연결)")
            Text("완료 입력: ${g.getInt("completed_sessions")}회")
            Text("기본 업적: ${g.getJSONArray("achievements")}")
            Text(g.getString("notice"))
        }
        Button(onClick=refresh,enabled=!busy) { Text("다시 불러오기") }
    }
}
