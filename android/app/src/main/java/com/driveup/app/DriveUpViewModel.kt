package com.driveup.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

data class Pref(val left: Int=2, val uturn: Int=3, val traffic: Int=2, val minutes: Int=10) {
    fun json()=JSONObject().put("left_turn",left).put("uturn",uturn).put("congestion",traffic).put("max_extra_minutes",minutes)
}
data class Place(val id:String, val name:String, val address:String, val latitude:Double, val longitude:Double) {
    fun point()=JSONObject().put("latitude",latitude).put("longitude",longitude)
}
data class State(val pref: Pref=Pref(), val result: JSONObject?=null, val growth: JSONObject?=null, val busy:Boolean=false, val message:String="", val sessionId:String?=null, val selectedRouteId:String?=null, val preview:JSONObject?=null, val origin:Place?=null, val destination:Place?=null, val places:List<Place> = emptyList(), val placeMode:String="", val searched:Boolean=false)
class DriveUpViewModel: ViewModel() {
    var state by mutableStateOf(State()); private set
    private val api=Api()
    fun pref(p:Pref) { state=state.copy(pref=p,result=null,sessionId=null,selectedRouteId=null) }
    fun reconnect() { if(!state.busy) {state=State();load()} }
    private fun work(block:suspend ()->Unit) {
        if(state.busy) return
        state=state.copy(busy=true,message="")
        viewModelScope.launch {
            try { block() }
            catch(e:CancellationException) { throw e }
            catch(e:Exception) { state=state.copy(message=e.message ?: "연결을 확인하고 다시 시도하세요.") }
            finally { state=state.copy(busy=false) }
        }
    }
    fun load()=work {
        val p=api.request("/api/v1/preferences")
        state=state.copy(pref=Pref(p.getInt("left_turn"),p.getInt("uturn"),p.getInt("congestion"),p.getInt("max_extra_minutes")),growth=api.request("/api/v1/growth"))
        // An older local server may not yet have preview metadata.
        try { state=state.copy(preview=api.request("/api/v1/preview-status")) }
        catch(e:CancellationException) {throw e}
        catch(_:Exception) {state=state.copy(preview=null)}
    }
    fun save()=work { api.request("/api/v1/preferences","PUT",state.pref.json()); state=state.copy(message="성향을 저장했습니다.") }
    fun clearSearch() { state=state.copy(places=emptyList(),placeMode="",searched=false,message="") }
    fun search(query:String)=work {
        state=state.copy(places=emptyList(),searched=false)
        val q=query.trim()
        check(q.isNotEmpty() && q.length<=80) { "검색어를 1~80자로 입력하세요." }
        val response=api.request("/api/v1/places?q="+java.net.URLEncoder.encode(q,"UTF-8"))
        val items=response.getJSONArray("items")
        val places=(0 until items.length()).map { i ->
            val p=items.getJSONObject(i)
            Place(p.getString("id"),p.getString("name"),p.optString("address"),p.getDouble("latitude"),p.getDouble("longitude"))
        }
        state=state.copy(places=places,placeMode=response.optString("mode"),searched=true)
    }
    fun select(place:Place, origin:Boolean) {
        if(state.busy) return
        state=if(origin) state.copy(origin=place,result=null,sessionId=null,selectedRouteId=null,message="")
              else state.copy(destination=place,result=null,sessionId=null,selectedRouteId=null,message="")
    }
    fun compare()=work {
        state=state.copy(result=null,sessionId=null,selectedRouteId=null)
        val origin=state.origin ?: error("출발지를 선택하세요.")
        val destination=state.destination ?: error("목적지를 선택하세요.")
        check(origin.latitude!=destination.latitude || origin.longitude!=destination.longitude) { "출발지와 목적지는 다르게 선택하세요." }
        val req=JSONObject().put("origin",origin.point()).put("destination",destination.point()).put("preferences",state.pref.json())
        state=state.copy(result=api.request("/api/v1/routes/analyze","POST",req))
    }
    fun demo(scenario:String="normal")=work {
        state=state.copy(result=null,sessionId=null,selectedRouteId=null,origin=null,destination=null)
        val req=JSONObject().put("origin",JSONObject().put("latitude",37).put("longitude",127))
            .put("destination",JSONObject().put("latitude",37.03).put("longitude",127.03))
            .put("preferences",state.pref.json()).put("scenario",scenario)
        state=state.copy(result=api.request("/api/v1/routes/analyze","POST",req))
    }
    fun selectRoute(id: String) {
        val routes = state.result?.optJSONArray("routes") ?: return
        if (!state.busy && state.sessionId == null && (0 until routes.length()).any { routes.getJSONObject(it).getString("id") == id })
            state = state.copy(selectedRouteId = id)
    }

    fun finish()=work {
        val r=state.result ?: error("먼저 경로를 조회하세요.")
        check(r.optString("mode") != "REPLAY") { "저장 응답 재생은 실제 주행 완료나 XP를 지급하지 않습니다." }
        val choice = requireNotNull(state.selectedRouteId) { "이용한 경로를 선택하세요." }
        var sid=state.sessionId
        if(sid==null) {
            val s=api.request("/api/v1/sessions","POST",JSONObject().put("search_id",r.getString("search_id")).put("route_id",choice))
            sid=s.getString("session_id")
            state=state.copy(sessionId=sid)
        }
        val g=api.request("/api/v1/sessions/$sid/finish","POST",JSONObject())
        state=state.copy(growth=g,message="이번 지급: ${g.getInt("awarded_xp")} XP (실제 주행 인증 아님)")
    }
}
