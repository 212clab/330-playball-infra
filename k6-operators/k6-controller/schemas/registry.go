package schemas

import (
	"encoding/json"
	"fmt"
)

type FieldDef struct {
	Type     string `json:"type"`
	Required bool   `json:"required"`
	Example  string `json:"example,omitempty"`
}

type EndpointDef struct {
	Name         string              `json:"name"`
	Method       string              `json:"method"`
	Path         string              `json:"path"`
	RequiresAuth bool                `json:"requiresAuth"`
	Schema       map[string]FieldDef `json:"schema"`
}

// SchemaJSON returns the schema as a JSON string for template rendering
func (e EndpointDef) SchemaJSON() string {
	if e.Schema == nil {
		return "{}"
	}
	b, err := json.Marshal(e.Schema)
	if err != nil {
		return "{}"
	}
	return string(b)
}

type ServiceDef struct {
	Name        string        `json:"name"`
	DisplayName string        `json:"displayName"`
	Description string        `json:"description"`
	Prefix      string        `json:"prefix"`
	Endpoints   []EndpointDef `json:"endpoints"`
}

var services = map[string]*ServiceDef{}

func RegisterService(svc *ServiceDef) {
	services[svc.Name] = svc
}

// serviceOrder defines the display order of services
var serviceOrder = []string{"auth", "queue", "recommendation", "seat", "order"}

func GetAllServices() []*ServiceDef {
	result := make([]*ServiceDef, 0, len(services))
	// Return in defined order
	for _, name := range serviceOrder {
		if svc, ok := services[name]; ok {
			result = append(result, svc)
		}
	}
	// Append any services not in the order list
	for name, svc := range services {
		found := false
		for _, n := range serviceOrder {
			if n == name {
				found = true
				break
			}
		}
		if !found {
			result = append(result, svc)
		}
	}
	return result
}

func GetService(name string) *ServiceDef {
	return services[name]
}

func GetServiceEndpoints(name string) []EndpointDef {
	svc := services[name]
	if svc == nil {
		return nil
	}
	return svc.Endpoints
}

func GetEndpoint(serviceName, endpointName string) *EndpointDef {
	svc := services[serviceName]
	if svc == nil {
		return nil
	}
	for _, ep := range svc.Endpoints {
		if ep.Name == endpointName {
			return &ep
		}
	}
	return nil
}

func GetSchema(serviceName, endpointName string) map[string]FieldDef {
	ep := GetEndpoint(serviceName, endpointName)
	if ep == nil {
		return nil
	}
	return ep.Schema
}

// GenerateDefaultData creates default request data JSON from schema examples
func GenerateDefaultData(serviceName, endpointName string) string {
	ep := GetEndpoint(serviceName, endpointName)
	if ep == nil || len(ep.Schema) == 0 {
		return "[]"
	}

	// Build a single object with example values
	obj := make(map[string]interface{})
	for fieldName, fieldDef := range ep.Schema {
		if fieldDef.Example == "" {
			continue
		}
		switch fieldDef.Type {
		case "number":
			// Parse as number
			var num float64
			fmt.Sscanf(fieldDef.Example, "%f", &num)
			obj[fieldName] = num
		case "boolean":
			obj[fieldName] = fieldDef.Example == "true"
		default:
			obj[fieldName] = fieldDef.Example
		}
	}

	// Wrap in array
	arr := []map[string]interface{}{obj}
	b, err := json.Marshal(arr)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func ValidateRequestData(serviceName, endpointName string, data []map[string]interface{}) []string {
	endpoint := GetEndpoint(serviceName, endpointName)
	if endpoint == nil {
		return []string{fmt.Sprintf("Endpoint not found: %s/%s", serviceName, endpointName)}
	}

	schema := endpoint.Schema

	// Empty schema means no validation needed
	if len(schema) == 0 {
		return nil
	}

	var errors []string

	for i, item := range data {
		for fieldName, fieldDef := range schema {
			if fieldDef.Required {
				val, exists := item[fieldName]
				if !exists || val == nil {
					errors = append(errors, fmt.Sprintf("item[%d]: missing required field '%s'", i, fieldName))
					continue
				}

				// Type check
				switch fieldDef.Type {
				case "number":
					switch val.(type) {
					case float64, int, int64:
						// OK
					default:
						errors = append(errors, fmt.Sprintf("item[%d]: field '%s' must be a number", i, fieldName))
					}
				case "string":
					if _, ok := val.(string); !ok {
						errors = append(errors, fmt.Sprintf("item[%d]: field '%s' must be a string", i, fieldName))
					}
				}
			}
		}
	}

	return errors
}
