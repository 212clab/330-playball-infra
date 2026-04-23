package schemas

func init() {
	RegisterService(&ServiceDef{
		Name:        "cdn",
		DisplayName: "CDN (실시간 통계 시뮬)",
		Description: "CloudFront 실시간 로그 파이프라인 데모 — X-Client-IP 랜덤화로 유니크 방문자 수 시뮬레이션",
		Prefix:      "",
		Endpoints: []EndpointDef{
			{
				Name:         "traffic-macro",
				Method:       "GET",
				Path:         "/healthz",
				RequiresAuth: false,
				Schema:       map[string]FieldDef{},
			},
		},
	})
}
