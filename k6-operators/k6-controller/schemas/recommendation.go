package schemas

func init() {
	RegisterService(&ServiceDef{
		Name:        "recommendation",
		DisplayName: "Recommendation (추천선택)",
		Description: "추천 ON: 매치옵션 → 큐 → 추천진입 → 추천블럭 → 자동배정",
		Prefix:      "/seat/matches",
		Endpoints: []EndpointDef{
			{
				Name:         "booking-options-on",
				Method:       "POST",
				Path:         "/seat/matches/{matchId}/booking-options",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId":               {Type: "number", Required: true, Example: "100"},
					"recommendationEnabled": {Type: "boolean", Required: true, Example: "true"},
					"ticketCount":           {Type: "number", Required: true, Example: "3"},
					"nearAdjacentToggle":    {Type: "boolean", Required: true, Example: "true"},
				},
			},
			{
				Name:         "seat-entry",
				Method:       "GET",
				Path:         "/seat/matches/{matchId}/recommendations/seat-entry",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
				},
			},
			{
				Name:         "blocks",
				Method:       "GET",
				Path:         "/seat/matches/{matchId}/recommendations/blocks",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
				},
			},
			{
				Name:         "assign",
				Method:       "POST",
				Path:         "/seat/matches/{matchId}/recommendations/blocks/{blockId}/assign",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
					"blockId": {Type: "number", Required: true, Example: "1"},
				},
			},
			{
				Name:         "flow",
				Method:       "POST",
				Path:         "매치옵션(ON) → 큐진입 → 폴링 → 추천진입 → 추천블럭 → 1순위 자동배정",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId":            {Type: "number", Required: true, Example: "100"},
					"ticketCount":        {Type: "number", Required: false, Example: "3"},
					"nearAdjacentToggle": {Type: "boolean", Required: false, Example: "true"},
				},
			},
		},
	})
}
