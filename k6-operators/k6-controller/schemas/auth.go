package schemas

func init() {
	RegisterService(&ServiceDef{
		Name:        "auth",
		DisplayName: "Auth (인증)",
		Description: "사용자 인증",
		Prefix:      "/auth",
		Endpoints: []EndpointDef{
			{
				Name:         "me",
				Method:       "GET",
				Path:         "/auth/me",
				RequiresAuth: true,
				Schema:       map[string]FieldDef{},
			},
			{
				Name:         "loadtest-signup",
				Method:       "POST",
				Path:         "/auth/loadtest/signup",
				RequiresAuth: false,
				Schema: map[string]FieldDef{
					"loginId":  {Type: "string", Required: true, Example: "1"},
					"password": {Type: "string", Required: true, Example: "1234"},
				},
			},
			{
				Name:         "loadtest-login",
				Method:       "POST",
				Path:         "/auth/loadtest/login",
				RequiresAuth: false,
				Schema: map[string]FieldDef{
					"loginId":  {Type: "string", Required: true, Example: "1"},
					"password": {Type: "string", Required: true, Example: "1234"},
				},
			},
		},
	})
}
