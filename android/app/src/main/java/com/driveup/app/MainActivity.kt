package com.driveup.app

import android.os.Bundle
import android.content.Intent
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.driveup.app.feature.preferences.PreferencesScreen
import com.driveup.app.feature.growth.GrowthScreen

class MainActivity:ComponentActivity() {
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        PreviewConnection.initialize(applicationContext)
        setContent { MaterialTheme { DriveUpApp(initialTab=intent.getIntExtra("initial_tab",0)) } }
    }
}
@Composable fun DriveUpApp(initialTab:Int=0,vm:DriveUpViewModel=viewModel()) {
    var tab by remember { mutableIntStateOf(initialTab.coerceIn(0,2)) }
    var connectionOpen by remember { mutableStateOf(false) }
    val s=vm.state
    val context=LocalContext.current
    LaunchedEffect(Unit) { vm.load() }
    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(20.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)) {
            Text("DriveUp 시작앱",style=MaterialTheme.typography.headlineMedium)
            Text("앱 버전 ${BuildConfig.VERSION_NAME}",style=MaterialTheme.typography.labelMedium)
            Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick={connectionOpen=true},enabled=!s.busy) {Text("서버 연결")}
                OutlinedButton(onClick={vm.load()},enabled=!s.busy) {Text("업데이트 확인")}
            }
            OutlinedButton(onClick={
                context.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(PreviewConnection.url()+"/download")))
            }) { Text("최신 APK 다운로드") }
            s.preview?.let { preview ->
                Text("서버 ${preview.optString("server_version")} · ${preview.optString("updated_at")}",style=MaterialTheme.typography.labelMedium)
                Text(preview.optString("summary"))
                if(preview.optInt("latest_app_version_code",0)>BuildConfig.VERSION_CODE) Text("새 앱 버전이 있습니다. 팀에서 공유한 APK를 설치해 주세요.")
            }
            Text("지도는 실제 지도입니다. 검색·경로의 데이터 종류는 결과에 표시됩니다.")
            Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                listOf("경로","성향","성장").forEachIndexed { i,t -> OutlinedButton(onClick={tab=i}) { Text(t) } }
            }
            if(s.busy) LoadingStatusRow("정보를 불러오는 중…")
            if(s.message.isNotEmpty()) Text(s.message)
            when(tab) {
                1 -> PreferencesScreen(s.pref,vm::pref,vm::save,vm::load,s.busy)
                2 -> GrowthScreen(s.growth,vm::load,s.busy)
                else -> {
                    val mapState = remember(s.result,s.origin,s.destination,s.selectedRouteId) {
                        runCatching {
                            val result=s.result
                            val routes=org.json.JSONArray()
                            if(result?.optString("mode") in setOf("REPLAY","REAL")) {
                                val raw=result!!.getJSONArray("routes")
                                for(i in 0 until raw.length()) {
                                    val r=raw.getJSONObject(i)
                                    routes.put(org.json.JSONObject().put("id",r.getString("id")).put("geometry",r.getJSONArray("geometry")))
                                }
                            }
                            NativeRouteState.parse(org.json.JSONObject().put("owner","compose-debug").put("revision",1).put("source",result?.optString("mode") ?: "")
                                .put("origin",s.origin?.point() ?: org.json.JSONObject.NULL).put("destination",s.destination?.point() ?: org.json.JSONObject.NULL)
                                .put("routes",routes).put("fastestRouteId",if(routes.length()>0) result!!.opt("fastest_route_id") else org.json.JSONObject.NULL)
                                .put("recommendedRouteId",org.json.JSONObject.NULL)
                                .put("selectedRouteId",s.selectedRouteId ?: org.json.JSONObject.NULL))
                        }.getOrDefault(NativeRouteState())
                    }
                    KakaoMapPanel(routeState = mapState)
                    PlaceSelection(vm)
                    Button(onClick={vm.demo()},enabled=!s.busy) { Text("예시 경로 비교") }
                    Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick={vm.demo("single")},enabled=!s.busy) { Text("대안 없음") }
                        OutlinedButton(onClick={vm.demo("failure")},enabled=!s.busy) { Text("오류 시험") }
                    }
                    s.result?.let { r ->
                        Text("데이터: ${r.optString("mode")}",style=MaterialTheme.typography.titleMedium)
                        val rs=r.getJSONArray("routes")
                        for(i in 0 until rs.length()) {
                            val route=rs.getJSONObject(i)
                            HorizontalDivider()
                            val id = route.getString("id")
                            OutlinedButton(onClick = { vm.selectRoute(id) }, enabled = !s.busy && s.sessionId == null) {
                                Text("후보 ${'A' + i}" + if (s.selectedRouteId == id) " · 선택됨" else "")
                            }
                            Text("${route.getInt("duration_sec")/60}분 / ${route.getInt("distance_m")}m")
                            Text("좌회전 ${route.opt("left_turns")}회 / 유턴 ${route.opt("uturns")}회")
                        }
                        Button(onClick=vm::finish,enabled=!s.busy && s.selectedRouteId != null) { Text("선택 경로 이용 완료 입력") }
                        Text("완료 입력은 실제 주행을 확인한 기록이 아닙니다.")
                    }
                }
            }
        }
    }
    if(connectionOpen) ConnectionDialog(onClose={connectionOpen=false},onSaved={connectionOpen=false;vm.reconnect()})
}
