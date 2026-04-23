package schemas

func init() {
	RegisterService(&ServiceDef{
		Name:        "queue",
		DisplayName: "Queue (대기열)",
		Description: "Phase 1: 대기열 진입 및 폴링",
		Prefix:      "/queue/matches",
		Endpoints: []EndpointDef{
			{
				Name:         "enter",
				Method:       "POST",
				Path:         "/queue/matches/{matchId}/enter",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
				},
			},
			{
				Name:         "status",
				Method:       "GET",
				Path:         "/queue/matches/{matchId}/status",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
				},
			},
			{
				Name:         "flow",
				Method:       "POST",
				Path:         "매치옵션 → 큐진입 → 폴링(READY) → 좌석진입",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId":               {Type: "number", Required: true, Example: "100"},
					"recommendationEnabled": {Type: "boolean", Required: false, Example: "true"},
					"ticketCount":           {Type: "number", Required: false, Example: "3"},
					"nearAdjacentToggle":    {Type: "boolean", Required: false, Example: "true"},
				},
			},
		},
	})
}
