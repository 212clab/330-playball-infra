package schemas

func init() {
	RegisterService(&ServiceDef{
		Name:        "seat",
		DisplayName: "Seat (직접선택)",
		Description: "추천 OFF: 매치옵션 → 큐 → 포도알 → 섹션블럭 → 좌석선점",
		Prefix:      "/seat/matches",
		Endpoints: []EndpointDef{
			{
				Name:         "booking-options-off",
				Method:       "POST",
				Path:         "/seat/matches/{matchId}/booking-options",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId":               {Type: "number", Required: true, Example: "100"},
					"recommendationEnabled": {Type: "boolean", Required: true, Example: "false"},
				},
			},
			{
				Name:         "seat-groups",
				Method:       "GET",
				Path:         "/seat/matches/{matchId}/seat-groups",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
				},
			},
			{
				Name:         "section-blocks",
				Method:       "GET",
				Path:         "/seat/matches/{matchId}/sections/{sectionId}/blocks",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId":   {Type: "number", Required: true, Example: "100"},
					"sectionId": {Type: "number", Required: true, Example: "5"},
				},
			},
			{
				Name:         "seat-holds",
				Method:       "POST",
				Path:         "/seat/matches/{matchId}/seat-holds",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
					"seatIds": {Type: "array", Required: true, Example: "[149801, 149802]"},
				},
			},
			{
				Name:         "flow",
				Method:       "POST",
				Path:         "매치옵션(OFF) → 큐진입 → 폴링 → 포도알 → 섹션블럭 → 좌석선점",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
				},
			},
		},
	})
}
