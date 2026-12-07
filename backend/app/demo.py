from .models import Route, Point

def demo_routes(scenario: str) -> list[Route]:
    # Synthetic paths and counts; they have NOT been collected on real roads.
    data = [("demo-fast",1800,10000,6,4,2,4,.7),
            ("demo-easy",2040,10800,3,4,0,1,.3),
            ("demo-long",2460,13000,0,1,0,0,.1)]
    routes = [Route(id=i,duration_sec=t,distance_m=d,left_turns=l,right_turns=r,uturns=u,complex_maneuvers=c,
        congestion=traffic,traffic_coverage=1,geometry=[Point(latitude=37,longitude=127),
        Point(latitude=37.01+n*.004,longitude=127.01),Point(latitude=37.03,longitude=127.03)])
        for n,(i,t,d,l,r,u,c,traffic) in enumerate(data)]
    if scenario == "single": return routes[:1]
    if scenario == "missing_traffic":
        routes[1].congestion = None
        routes[1].traffic_coverage = 0
    return routes
