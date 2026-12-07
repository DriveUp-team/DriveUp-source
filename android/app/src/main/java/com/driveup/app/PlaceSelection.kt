package com.driveup.app

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
fun PlaceSelection(vm:DriveUpViewModel) {
    val s=vm.state
    var target by remember { mutableStateOf<Boolean?>(null) }
    var query by remember { mutableStateOf("") }
    Column(verticalArrangement=Arrangement.spacedBy(8.dp)) {
        Text("어디로 연습하러 갈까요?",style=MaterialTheme.typography.titleMedium)
        OutlinedButton(onClick={vm.clearSearch();query="";target=true},enabled=!s.busy) {
            Text("출발지: ${s.origin?.name ?: "선택하기"}")
        }
        OutlinedButton(onClick={vm.clearSearch();query="";target=false},enabled=!s.busy) {
            Text("목적지: ${s.destination?.name ?: "선택하기"}")
        }
        Button(onClick=vm::compare,enabled=!s.busy && s.origin!=null && s.destination!=null) { Text("선택한 장소로 경로 비교") }
        Text("지도는 현재 서울 시청을 표시합니다. 선택 장소·경로 표시는 아직 연결 전입니다.",style=MaterialTheme.typography.bodySmall)
    }
    target?.let { origin ->
        AlertDialog(
            onDismissRequest={if(!s.busy) target=null},
            title={Text(if(origin) "출발지 찾기" else "목적지 찾기")},
            text={
                Column(Modifier.heightIn(max=440.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(8.dp)) {
                    Text("예시 서버에서는 ‘연습’으로 검색하세요. 실제 장소 검색은 서버 연동 후 사용할 수 있습니다.")
                    OutlinedTextField(value=query,onValueChange={query=it;vm.clearSearch()},label={Text("장소 이름")},singleLine=true,enabled=!s.busy)
                    Button(onClick={vm.search(query)},enabled=!s.busy && query.trim().length in 1..80) {Text("검색")}
                    if(s.busy) LoadingStatusRow("장소를 검색하는 중…")
                    if(s.message.isNotEmpty()) Text(s.message)
                    if(s.searched) {
                        Text(if(s.placeMode=="MOCK") "예시 장소 · 실제 장소가 아닙니다" else if(s.placeMode=="REAL") "실제 장소 검색 결과" else "데이터: ${s.placeMode}")
                        if(s.places.isEmpty()) Text("검색 결과가 없습니다. 다른 이름으로 검색하세요.")
                    }
                    s.places.forEach { place ->
                        OutlinedButton(onClick={vm.select(place,origin);target=null},enabled=!s.busy) {
                            Column {Text(place.name);Text(place.address,style=MaterialTheme.typography.bodySmall)}
                        }
                    }
                }
            },
            confirmButton={TextButton(onClick={target=null},enabled=!s.busy) {Text("닫기")}}
        )
    }
}
