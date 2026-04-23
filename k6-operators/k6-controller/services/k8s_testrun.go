package services

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"

	"github.com/my-org/k6-controller/scripts"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// TOKEN_FILE_THRESHOLD defines when to use SharedArray token file approach
const TOKEN_FILE_THRESHOLD = 100

// TOKENS_PER_CONFIGMAP limits tokens per ConfigMap to stay under 1MB limit
const TOKENS_PER_CONFIGMAP = 1000

// CreateTestRun creates a k6 TestRun CRD in the cluster
func (s *K8sService) CreateTestRun(name, service, endpoint, targetURL string, vus int, duration string, parallelism int, requestData []map[string]interface{}, authMode string, authTokens []string, triggeredBy string) error {
	if s.dynamicClient == nil || s.clientset == nil {
		return fmt.Errorf("k8s client not initialized")
	}

	if targetURL == "" {
		targetURL = os.Getenv("TARGET_URL")
	}

	// Determine if we need to use token file approach (for large token sets)
	useTokenFile := len(authTokens) > TOKEN_FILE_THRESHOLD

	// Create ConfigMap with k6 script
	configMapName := fmt.Sprintf("%s-%s-script", service, endpoint)

	var tokenConfigMapNames []string
	var err error
	if useTokenFile {
		// Split tokens into multiple ConfigMaps to avoid 1MB limit
		tokenConfigMapNames, err = s.createTokenConfigMaps(fmt.Sprintf("%s-%s-tokens", service, endpoint), authTokens)
		if err != nil {
			return fmt.Errorf("failed to create token configmaps: %w", err)
		}
	}

	// Create script ConfigMap using bundled script
	if err := s.createScriptConfigMapFromBundle(configMapName, service, endpoint); err != nil {
		return fmt.Errorf("failed to create script configmap: %w", err)
	}

	// Serialize request data and tokens for env vars
	requestDataJSON, _ := json.Marshal(requestData)
	authTokensJSON := "[]"
	if !useTokenFile && len(authTokens) > 0 {
		if b, err := json.Marshal(authTokens); err == nil {
			authTokensJSON = string(b)
		}
	}

	runnerEnv := []map[string]interface{}{
		{"name": "TARGET_URL", "value": targetURL},
		{"name": "SERVICE", "value": service},
		{"name": "ENDPOINT", "value": endpoint},
		{"name": "VUS", "value": fmt.Sprintf("%d", vus)},
		{"name": "DURATION", "value": duration},
		{"name": "REQUEST_DATA", "value": string(requestDataJSON)},
		{"name": "AUTH_MODE", "value": authMode},
		{"name": "AUTH_TOKENS", "value": authTokensJSON},
		{"name": "TEST_ID", "value": name},
		{"name": "TRIGGERED_BY", "value": triggeredBy},
		{"name": "INTERNAL_API_KEY", "value": os.Getenv("INTERNAL_API_KEY")},
	}

	// Add token file path if using token file approach
	if useTokenFile && len(tokenConfigMapNames) > 0 {
		runnerEnv = append(runnerEnv, map[string]interface{}{
			"name": "AUTH_TOKENS_FILE", "value": "/data/tokens-0/tokens.json",
		})
	}

	if remoteWriteURL := resolveK6PrometheusRemoteWriteURL(targetURL); remoteWriteURL != "" {
		runnerEnv = append(runnerEnv,
			map[string]interface{}{"name": "K6_OUT", "value": "experimental-prometheus-rw"},
			map[string]interface{}{"name": "K6_PROMETHEUS_RW_SERVER_URL", "value": remoteWriteURL},
			map[string]interface{}{"name": "K6_PROMETHEUS_RW_JOB_NAME", "value": name},
			map[string]interface{}{"name": "K6_PROMETHEUS_RW_EXTRA_LABELS", "value": fmt.Sprintf("testid=%s", name)},
		)
	}

	testRunGVR := schema.GroupVersionResource{
		Group:    "k6.io",
		Version:  "v1alpha1",
		Resource: "testruns",
	}

	// Build runner spec
	// Use EKS nodegroup label for k6-2xlarge node (single large node)
	runnerSpec := map[string]interface{}{
		"env": runnerEnv,
		"resources": map[string]interface{}{
			"requests": map[string]interface{}{
				"cpu":    "2000m",
				"memory": "4Gi",
			},
			"limits": map[string]interface{}{
				"cpu":    "6000m",
				"memory": "12Gi",
			},
		},
		"nodeSelector": map[string]interface{}{
			"eks.amazonaws.com/nodegroup": "playball-loadtest-k6-2xlarge",
		},
	}

	// Add token ConfigMap volume mounts if using token file approach
	if useTokenFile && len(tokenConfigMapNames) > 0 {
		volumes := make([]map[string]interface{}, len(tokenConfigMapNames))
		volumeMounts := make([]map[string]interface{}, len(tokenConfigMapNames))
		for i, cmName := range tokenConfigMapNames {
			volumes[i] = map[string]interface{}{
				"name": fmt.Sprintf("tokens-%d", i),
				"configMap": map[string]interface{}{
					"name": cmName,
				},
			}
			volumeMounts[i] = map[string]interface{}{
				"name":      fmt.Sprintf("tokens-%d", i),
				"mountPath": fmt.Sprintf("/data/tokens-%d", i),
				"readOnly":  true,
			}
		}
		runnerSpec["volumes"] = volumes
		runnerSpec["volumeMounts"] = volumeMounts
	}

	// Build initializer spec (same node as runner)
	initializerEnv := []map[string]interface{}{
		{"name": "VUS", "value": fmt.Sprintf("%d", vus)},
		{"name": "DURATION", "value": duration},
	}
	initializerSpec := map[string]interface{}{
		"env": initializerEnv,
		"nodeSelector": map[string]interface{}{
			"eks.amazonaws.com/nodegroup": "playball-loadtest-k6-2xlarge",
		},
	}

	// Build spec
	testRunSpec := map[string]interface{}{
		"parallelism": parallelism,
		"paused":      "false",
		"script": map[string]interface{}{
			"configMap": map[string]interface{}{
				"name": fmt.Sprintf("%s-%s-script", service, endpoint),
				"file": "test.js",
			},
		},
		"runner":      runnerSpec,
		"initializer": initializerSpec,
	}

	// Add volume mounts to initializer if needed
	if useTokenFile && len(tokenConfigMapNames) > 0 {
		volumes := make([]map[string]interface{}, len(tokenConfigMapNames))
		volumeMounts := make([]map[string]interface{}, len(tokenConfigMapNames))
		for i, cmName := range tokenConfigMapNames {
			volumes[i] = map[string]interface{}{
				"name": fmt.Sprintf("tokens-%d", i),
				"configMap": map[string]interface{}{
					"name": cmName,
				},
			}
			volumeMounts[i] = map[string]interface{}{
				"name":      fmt.Sprintf("tokens-%d", i),
				"mountPath": fmt.Sprintf("/data/tokens-%d", i),
				"readOnly":  true,
			}
		}
		initializerSpec["volumes"] = volumes
		initializerSpec["volumeMounts"] = volumeMounts
	}

	testRun := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "k6.io/v1alpha1",
			"kind":       "TestRun",
			"metadata": map[string]interface{}{
				"name":      name,
				"namespace": s.namespace,
			},
			"spec": testRunSpec,
		},
	}

	_, err = s.dynamicClient.Resource(testRunGVR).Namespace(s.namespace).Create(context.TODO(), testRun, metav1.CreateOptions{})
	return err
}

// createScriptConfigMapFromBundle creates a ConfigMap with bundled k6 script
func (s *K8sService) createScriptConfigMapFromBundle(name, service, endpoint string) error {
	// Read bundled script from embedded filesystem
	scriptPath := filepath.Join("dist", service, endpoint+".js")
	script, err := scripts.BundledScripts.ReadFile(scriptPath)
	if err != nil {
		return fmt.Errorf("bundled script not found: %s (run 'npm run build:k6' first)", scriptPath)
	}

	configMap := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: s.namespace,
		},
		Data: map[string]string{
			"test.js": string(script),
		},
	}

	// Delete existing ConfigMap if it exists
	_ = s.clientset.CoreV1().ConfigMaps(s.namespace).Delete(context.TODO(), name, metav1.DeleteOptions{})

	_, err = s.clientset.CoreV1().ConfigMaps(s.namespace).Create(context.TODO(), configMap, metav1.CreateOptions{})
	return err
}

// createTokenConfigMaps creates multiple ConfigMaps to store tokens (to avoid 1MB limit)
func (s *K8sService) createTokenConfigMaps(baseName string, authTokens []string) ([]string, error) {
	var configMapNames []string
	totalTokens := len(authTokens)
	numChunks := (totalTokens + TOKENS_PER_CONFIGMAP - 1) / TOKENS_PER_CONFIGMAP

	log.Printf("[createTokenConfigMaps] Splitting %d tokens into %d ConfigMaps", totalTokens, numChunks)

	for i := 0; i < numChunks; i++ {
		start := i * TOKENS_PER_CONFIGMAP
		end := start + TOKENS_PER_CONFIGMAP
		if end > totalTokens {
			end = totalTokens
		}

		chunk := authTokens[start:end]
		chunkJSON, err := json.Marshal(chunk)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal token chunk %d: %w", i, err)
		}

		cmName := fmt.Sprintf("%s-%d", baseName, i)
		configMap := &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      cmName,
				Namespace: s.namespace,
			},
			Data: map[string]string{
				"tokens.json": string(chunkJSON),
			},
		}

		_ = s.clientset.CoreV1().ConfigMaps(s.namespace).Delete(context.TODO(), cmName, metav1.DeleteOptions{})

		_, err = s.clientset.CoreV1().ConfigMaps(s.namespace).Create(context.TODO(), configMap, metav1.CreateOptions{})
		if err != nil {
			return nil, fmt.Errorf("failed to create ConfigMap %s: %w", cmName, err)
		}

		log.Printf("[createTokenConfigMaps] Created ConfigMap %s with %d tokens (%d bytes)", cmName, len(chunk), len(chunkJSON))
		configMapNames = append(configMapNames, cmName)
	}

	return configMapNames, nil
}

// resolveK6PrometheusRemoteWriteURL returns the Prometheus remote write URL
func resolveK6PrometheusRemoteWriteURL(targetURL string) string {
	if explicit := os.Getenv("K6_PROMETHEUS_RW_SERVER_URL"); explicit != "" {
		return explicit
	}
	return "http://prom-prometheus.monitoring.svc.cluster.local:9090/api/v1/write"
}
