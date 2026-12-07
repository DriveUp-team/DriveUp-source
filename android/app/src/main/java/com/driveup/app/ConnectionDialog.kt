package com.driveup.app

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp

@Composable fun ConnectionDialog(onClose:()->Unit,onSaved:()->Unit) {
    var url by remember { mutableStateOf(PreviewConnection.url()) }
    var code by remember { mutableStateOf(PreviewConnection.code()) }
    var error by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest=onClose,title={Text("테스트 서버 연결")},text={
        Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
            Text("팀에서 공유한 서버 주소와 본인 접속 코드를 입력하세요.")
            OutlinedTextField(value=url,onValueChange={url=it},label={Text("서버 주소")},singleLine=true,modifier=Modifier.fillMaxWidth(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Uri))
            OutlinedTextField(value=code,onValueChange={code=it},label={Text("팀 접속 코드")},singleLine=true,modifier=Modifier.fillMaxWidth(),visualTransformation=PasswordVisualTransformation(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Password))
            if(error.isNotEmpty()) Text(error,color=MaterialTheme.colorScheme.error)
        }
    },confirmButton={TextButton(onClick={
        try { PreviewConnection.save(url,code);onSaved() }
        catch(e:Exception) {error=e.message ?: "입력값을 확인해 주세요."}
    }) {Text("연결")}},dismissButton={TextButton(onClick=onClose){Text("취소")}})
}
