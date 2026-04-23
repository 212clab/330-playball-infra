package schemas

func init() {
	RegisterService(&ServiceDef{
		Name:        "order",
		DisplayName: "Order (주문/결제)",
		Description: "주문서 조회 → 주문 생성 → 결제 처리",
		Prefix:      "/order/mypage/orders",
		Endpoints: []EndpointDef{
			{
				Name:         "sheet",
				Method:       "GET",
				Path:         "/order/mypage/orders/sheet",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId": {Type: "number", Required: true, Example: "100"},
					"seatIds": {Type: "string", Required: true, Example: "(Hold된 좌석 matchSeatId)"},
				},
			},
			{
				Name:         "create",
				Method:       "POST",
				Path:         "/order/mypage/orders",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId":          {Type: "number", Required: true, Example: "100"},
					"matchSeatIds":     {Type: "array", Required: true, Example: "[149801, 149802]"},
					"totalPrice":       {Type: "number", Required: true, Example: "42000"},
					"ordererName":      {Type: "string", Required: true, Example: "테스트"},
					"ordererEmail":     {Type: "string", Required: true, Example: "test@loadtest.com"},
					"ordererPhone":     {Type: "string", Required: true, Example: "010-0000-0000"},
					"ordererBirthDate": {Type: "string", Required: true, Example: "000000"},
				},
			},
			{
				Name:         "payment",
				Method:       "POST",
				Path:         "/order/mypage/orders/{orderId}/payment",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"orderId":       {Type: "number", Required: true, Example: "1"},
					"paymentMethod": {Type: "string", Required: true, Example: "TOSS_PAY"},
				},
			},
			{
				Name:         "flow",
				Method:       "POST",
				Path:         "매치옵션 → 큐 → 폴링 → 추천배정 → 주문서 → 주문생성 → 결제",
				RequiresAuth: true,
				Schema: map[string]FieldDef{
					"matchId":       {Type: "number", Required: true, Example: "100"},
					"ticketCount":   {Type: "number", Required: false, Example: "2"},
					"paymentMethod": {Type: "string", Required: false, Example: "TOSS_PAY"},
				},
			},
		},
	})
}
