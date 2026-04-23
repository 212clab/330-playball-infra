package services

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// TestRunDetailedStatus contains detailed status with pod info
type TestRunDetailedStatus struct {
	Stage     string   `json:"stage"`
	PodPhase  string   `json:"podPhase,omitempty"`
	PodErrors []string `json:"podErrors,omitempty"`
}

// GetTestRunStatus returns the current stage of a TestRun
func (s *K8sService) GetTestRunStatus(name string) (string, error) {
	if s.dynamicClient == nil {
		return "", fmt.Errorf("k8s dynamic client not initialized")
	}

	testRunGVR := schema.GroupVersionResource{
		Group:    "k6.io",
		Version:  "v1alpha1",
		Resource: "testruns",
	}

	result, err := s.dynamicClient.Resource(testRunGVR).Namespace(s.namespace).Get(context.TODO(), name, metav1.GetOptions{})
	if err != nil {
		return "", err
	}

	status, _, _ := unstructured.NestedString(result.Object, "status", "stage")
	if status == "" {
		status = "created"
	}

	return status, nil
}

// GetTestRunDetailedStatus returns TestRun status with Pod events
func (s *K8sService) GetTestRunDetailedStatus(name string) (*TestRunDetailedStatus, error) {
	if s.dynamicClient == nil || s.clientset == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}

	testRunGVR := schema.GroupVersionResource{
		Group:    "k6.io",
		Version:  "v1alpha1",
		Resource: "testruns",
	}

	result, err := s.dynamicClient.Resource(testRunGVR).Namespace(s.namespace).Get(context.TODO(), name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}

	stage, _, _ := unstructured.NestedString(result.Object, "status", "stage")
	if stage == "" {
		stage = "created"
	}

	detailed := &TestRunDetailedStatus{
		Stage:     stage,
		PodErrors: []string{},
	}

	// Get related Pods (k6 runner pods have k6_cr label)
	pods, err := s.clientset.CoreV1().Pods(s.namespace).List(context.TODO(), metav1.ListOptions{
		LabelSelector: fmt.Sprintf("k6_cr=%s", name),
	})
	if err != nil {
		return detailed, nil
	}

	// Check Pod status and events (prioritize runner pods over starter/stopper/initializer)
	for _, pod := range pods.Items {
		isRunnerPod := !strings.Contains(pod.Name, "starter") && !strings.Contains(pod.Name, "stopper") && !strings.Contains(pod.Name, "initializer")
		if isRunnerPod {
			detailed.PodPhase = string(pod.Status.Phase)
		} else if detailed.PodPhase == "" {
			// Only use non-runner pod phase if no runner pods exist yet
			detailed.PodPhase = string(pod.Status.Phase)
		}

		// Check container statuses for errors (skip normal waiting states)
		for _, cs := range pod.Status.ContainerStatuses {
			if cs.State.Waiting != nil && cs.State.Waiting.Reason != "" {
				if cs.State.Waiting.Reason == "ContainerCreating" || cs.State.Waiting.Reason == "PodInitializing" {
					continue
				}
				detailed.PodErrors = append(detailed.PodErrors,
					fmt.Sprintf("[%s] %s: %s", pod.Name, cs.State.Waiting.Reason, cs.State.Waiting.Message))
			}
		}

		// Get Pod events (especially Warning events)
		events, err := s.clientset.CoreV1().Events(s.namespace).List(context.TODO(), metav1.ListOptions{
			FieldSelector: fmt.Sprintf("involvedObject.name=%s,involvedObject.kind=Pod", pod.Name),
		})
		if err != nil {
			continue
		}

		for _, event := range events.Items {
			if event.Type == "Warning" {
				detailed.PodErrors = append(detailed.PodErrors,
					fmt.Sprintf("[%s] %s: %s", event.Reason, event.InvolvedObject.Name, event.Message))
			}
		}
	}

	// If no pods found and stage is still initialization, check for Job events
	if len(pods.Items) == 0 && (stage == "created" || stage == "initialization") {
		events, err := s.clientset.CoreV1().Events(s.namespace).List(context.TODO(), metav1.ListOptions{})
		if err == nil {
			for _, event := range events.Items {
				if event.Type == "Warning" && strings.Contains(event.InvolvedObject.Name, name) {
					detailed.PodErrors = append(detailed.PodErrors,
						fmt.Sprintf("[%s] %s: %s", event.Reason, event.InvolvedObject.Name, event.Message))
				}
			}
		}
	}

	// WORKAROUND for k6-operator bug: if stage is stuck at "initialized" but runner job has progressed
	if stage == "initialized" {
		jobs, err := s.clientset.BatchV1().Jobs(s.namespace).List(context.TODO(), metav1.ListOptions{
			LabelSelector: fmt.Sprintf("k6_cr=%s", name),
		})
		if err == nil {
			for _, job := range jobs.Items {
				if !strings.Contains(job.Name, "initializer") &&
					!strings.Contains(job.Name, "starter") &&
					!strings.Contains(job.Name, "stopper") {
					if job.Status.Succeeded > 0 {
						detailed.Stage = "finished"
					} else if job.Status.Failed > 0 {
						detailed.Stage = "error"
					} else if job.Status.Active > 0 {
						detailed.Stage = "started"
					}
					break
				}
			}
		}
	}

	return detailed, nil
}

// GetRunnerPodCount returns the number of runner pods for a TestRun
func (s *K8sService) GetRunnerPodCount(testRunName string) int {
	if s.clientset == nil {
		return 1
	}

	pods, err := s.clientset.CoreV1().Pods(s.namespace).List(context.TODO(), metav1.ListOptions{
		LabelSelector: fmt.Sprintf("k6_cr=%s", testRunName),
	})
	if err != nil {
		return 1
	}

	count := 0
	for _, pod := range pods.Items {
		if !strings.Contains(pod.Name, "starter") && !strings.Contains(pod.Name, "stopper") && !strings.Contains(pod.Name, "initializer") {
			count++
		}
	}

	if count == 0 {
		return 1
	}
	return count
}

// WaitForRunnerPods waits until expected number of runner pods are Running or timeout
// Returns: actual pod count, list of pod statuses, error
func (s *K8sService) WaitForRunnerPods(testRunName string, expectedCount int, timeout time.Duration) (int, []string, error) {
	if s.clientset == nil {
		return 0, nil, fmt.Errorf("k8s client not initialized")
	}

	deadline := time.Now().Add(timeout)
	pollInterval := 2 * time.Second

	for time.Now().Before(deadline) {
		pods, err := s.clientset.CoreV1().Pods(s.namespace).List(context.TODO(), metav1.ListOptions{
			LabelSelector: fmt.Sprintf("k6_cr=%s", testRunName),
		})
		if err != nil {
			time.Sleep(pollInterval)
			continue
		}

		var runnerPods []corev1.Pod
		for _, pod := range pods.Items {
			if !strings.Contains(pod.Name, "starter") && !strings.Contains(pod.Name, "stopper") && !strings.Contains(pod.Name, "initializer") {
				runnerPods = append(runnerPods, pod)
			}
		}

		// Count pods that are Running or Succeeded
		readyCount := 0
		var statuses []string
		for _, pod := range runnerPods {
			status := fmt.Sprintf("%s: %s", pod.Name, pod.Status.Phase)
			statuses = append(statuses, status)
			if pod.Status.Phase == corev1.PodRunning || pod.Status.Phase == corev1.PodSucceeded {
				readyCount++
			}
		}

		log.Printf("[WaitForRunnerPods] %s: %d/%d pods ready (expected: %d)", testRunName, readyCount, len(runnerPods), expectedCount)

		// All expected pods are ready
		if readyCount >= expectedCount {
			return readyCount, statuses, nil
		}

		// Some pods exist but not all - might be k6-operator bug
		if len(runnerPods) > 0 && len(runnerPods) < expectedCount {
			// Wait a bit more in case more pods are being created
			time.Sleep(pollInterval)
			continue
		}

		time.Sleep(pollInterval)
	}

	// Timeout - return what we have
	pods, _ := s.clientset.CoreV1().Pods(s.namespace).List(context.TODO(), metav1.ListOptions{
		LabelSelector: fmt.Sprintf("k6_cr=%s", testRunName),
	})

	var statuses []string
	count := 0
	if pods != nil {
		for _, pod := range pods.Items {
			if !strings.Contains(pod.Name, "starter") && !strings.Contains(pod.Name, "stopper") && !strings.Contains(pod.Name, "initializer") {
				statuses = append(statuses, fmt.Sprintf("%s: %s", pod.Name, pod.Status.Phase))
				count++
			}
		}
	}

	return count, statuses, fmt.Errorf("timeout waiting for %d pods, got %d", expectedCount, count)
}

// GetPodLogs returns logs from k6 runner pods for a given TestRun
func (s *K8sService) GetPodLogs(testRunName string, tailLines int64) ([]string, error) {
	if s.clientset == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}

	pods, err := s.clientset.CoreV1().Pods(s.namespace).List(context.TODO(), metav1.ListOptions{
		LabelSelector: fmt.Sprintf("k6_cr=%s", testRunName),
	})
	if err != nil {
		return nil, err
	}

	var allLogs []string
	runnerPodCount := 0
	for _, pod := range pods.Items {
		// Skip starter/stopper/initializer pods, only get runner pods
		if strings.Contains(pod.Name, "starter") || strings.Contains(pod.Name, "stopper") || strings.Contains(pod.Name, "initializer") {
			continue
		}
		runnerPodCount++
		log.Printf("[GetPodLogs] Collecting logs from pod: %s (phase: %s)", pod.Name, pod.Status.Phase)

		opts := &corev1.PodLogOptions{
			TailLines: &tailLines,
		}

		req := s.clientset.CoreV1().Pods(s.namespace).GetLogs(pod.Name, opts)
		logs, err := req.DoRaw(context.TODO())
		if err != nil {
			// Try previous container logs (for terminated pods)
			opts.Previous = true
			req = s.clientset.CoreV1().Pods(s.namespace).GetLogs(pod.Name, opts)
			logs, err = req.DoRaw(context.TODO())
			if err != nil {
				continue
			}
		}

		lines := strings.Split(string(logs), "\n")
		for _, line := range lines {
			if strings.TrimSpace(line) != "" {
				allLogs = append(allLogs, line)
			}
		}
	}

	log.Printf("[GetPodLogs] Collected %d log lines from %d runner pods", len(allLogs), runnerPodCount)
	return allLogs, nil
}

// ListTestRuns returns all TestRuns in the namespace
func (s *K8sService) ListTestRuns() ([]TestRunStatus, error) {
	if s.dynamicClient == nil {
		return nil, fmt.Errorf("k8s dynamic client not initialized")
	}

	testRunGVR := schema.GroupVersionResource{
		Group:    "k6.io",
		Version:  "v1alpha1",
		Resource: "testruns",
	}

	list, err := s.dynamicClient.Resource(testRunGVR).Namespace(s.namespace).List(context.TODO(), metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	var testRuns []TestRunStatus
	for _, item := range list.Items {
		name := item.GetName()
		status, _, _ := unstructured.NestedString(item.Object, "status", "stage")
		if status == "" {
			status = "created"
		}

		parallelism, _, _ := unstructured.NestedInt64(item.Object, "spec", "parallelism")

		testRuns = append(testRuns, TestRunStatus{
			Name:        name,
			Status:      status,
			Parallelism: int(parallelism),
		})
	}

	return testRuns, nil
}

// DeleteTestRun deletes a TestRun by name
func (s *K8sService) DeleteTestRun(name string) error {
	if s.dynamicClient == nil {
		return fmt.Errorf("k8s dynamic client not initialized")
	}

	testRunGVR := schema.GroupVersionResource{
		Group:    "k6.io",
		Version:  "v1alpha1",
		Resource: "testruns",
	}

	return s.dynamicClient.Resource(testRunGVR).Namespace(s.namespace).Delete(context.TODO(), name, metav1.DeleteOptions{})
}

// CleanupStaleTestRuns deletes TestRuns older than maxAge
func (s *K8sService) CleanupStaleTestRuns(maxAge time.Duration) (int, error) {
	if s.dynamicClient == nil {
		return 0, nil // Skip in local mode
	}

	testRunGVR := schema.GroupVersionResource{
		Group:    "k6.io",
		Version:  "v1alpha1",
		Resource: "testruns",
	}

	list, err := s.dynamicClient.Resource(testRunGVR).Namespace(s.namespace).List(context.TODO(), metav1.ListOptions{})
	if err != nil {
		return 0, err
	}

	deleted := 0
	cutoff := time.Now().Add(-maxAge)

	for _, item := range list.Items {
		creationTime := item.GetCreationTimestamp().Time
		if creationTime.Before(cutoff) {
			name := item.GetName()
			if err := s.DeleteTestRun(name); err != nil {
				log.Printf("[CleanupStaleTestRuns] Failed to delete %s: %v", name, err)
			} else {
				log.Printf("[CleanupStaleTestRuns] Deleted stale TestRun: %s (created %s ago)", name, time.Since(creationTime).Round(time.Minute))
				deleted++
			}
		}
	}

	return deleted, nil
}

// CleanupAllTestRuns deletes ALL TestRuns and related ConfigMaps (for cleanup before new test)
func (s *K8sService) CleanupAllTestRuns() error {
	if s.dynamicClient == nil {
		return nil // Skip in local mode
	}

	testRunGVR := schema.GroupVersionResource{
		Group:    "k6.io",
		Version:  "v1alpha1",
		Resource: "testruns",
	}

	list, err := s.dynamicClient.Resource(testRunGVR).Namespace(s.namespace).List(context.TODO(), metav1.ListOptions{})
	if err != nil {
		return err
	}

	for _, item := range list.Items {
		name := item.GetName()
		if err := s.DeleteTestRun(name); err != nil {
			log.Printf("[CleanupAllTestRuns] Failed to delete TestRun %s: %v", name, err)
		} else {
			log.Printf("[CleanupAllTestRuns] Deleted TestRun: %s", name)
		}
	}

	// Clean up all Jobs in namespace
	propagation := metav1.DeletePropagationBackground
	jobs, err := s.clientset.BatchV1().Jobs(s.namespace).List(context.TODO(), metav1.ListOptions{})
	if err != nil {
		log.Printf("[CleanupAllTestRuns] Failed to list Jobs: %v", err)
	} else {
		for _, job := range jobs.Items {
			if err := s.clientset.BatchV1().Jobs(s.namespace).Delete(context.TODO(), job.Name, metav1.DeleteOptions{
				PropagationPolicy: &propagation,
			}); err != nil {
				log.Printf("[CleanupAllTestRuns] Failed to delete Job %s: %v", job.Name, err)
			} else {
				log.Printf("[CleanupAllTestRuns] Deleted Job: %s", job.Name)
			}
		}
	}

	// Clean up related ConfigMaps (script and token ConfigMaps)
	configMaps, err := s.clientset.CoreV1().ConfigMaps(s.namespace).List(context.TODO(), metav1.ListOptions{})
	if err != nil {
		log.Printf("[CleanupAllTestRuns] Failed to list ConfigMaps: %v", err)
		return nil // Continue even if ConfigMap cleanup fails
	}

	for _, cm := range configMaps.Items {
		// Delete script and token ConfigMaps
		if strings.HasSuffix(cm.Name, "-script") || strings.Contains(cm.Name, "-tokens-") {
			if err := s.clientset.CoreV1().ConfigMaps(s.namespace).Delete(context.TODO(), cm.Name, metav1.DeleteOptions{}); err != nil {
				log.Printf("[CleanupAllTestRuns] Failed to delete ConfigMap %s: %v", cm.Name, err)
			} else {
				log.Printf("[CleanupAllTestRuns] Deleted ConfigMap: %s", cm.Name)
			}
		}
	}

	return nil
}
