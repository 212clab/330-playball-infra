.PHONY: help install-all uninstall-all prerequisites \
        install-alb-controller install-external-dns install-argocd \
        install-k6-operator install-k6-controller install-alb-ingress \
        port-forward-argocd port-forward-k6

# Default target
help:
	@echo "K6 Load Test Infrastructure - Bootstrap Commands"
	@echo ""
	@echo "Full Installation:"
	@echo "  make install-all              Install all components"
	@echo "  make install-all-no-ingress   Install all (skip ALB Ingress)"
	@echo "  make uninstall-all            Uninstall all components"
	@echo ""
	@echo "Individual Components:"
	@echo "  make install-alb-controller   Install AWS Load Balancer Controller"
	@echo "  make install-external-dns     Install External-DNS (Route53)"
	@echo "  make install-argocd           Install ArgoCD"
	@echo "  make install-k6-operator      Install k6-operator"
	@echo "  make install-k6-controller    Install k6-controller (Web UI)"
	@echo "  make install-alb-ingress      Install ALB Ingress"
	@echo ""
	@echo "Port Forwarding (Local Access):"
	@echo "  make port-forward-argocd      Forward ArgoCD to localhost:8080"
	@echo "  make port-forward-k6          Forward k6 Dashboard to localhost:8081"
	@echo ""
	@echo "Metrics (staging Prometheus):"
	@echo "  Grafana: https://grafana.staging.example.com"
	@echo ""
	@echo "Utilities:"
	@echo "  make prerequisites            Check prerequisites"
	@echo "  make create-k6-tests          Create k6 test resources"
	@echo "  make delete-k6-tests          Delete k6 test resources"

# Environment variables
export CLUSTER_NAME ?= playball-loadtest-eks
export AWS_REGION ?= ap-northeast-1
export AWS_ACCOUNT_ID ?= 444444444444
export AWS_PROFILE ?= ktcloud-pentest

SCRIPTS_DIR := scripts

# Prerequisites
prerequisites:
	@bash $(SCRIPTS_DIR)/00-prerequisites.sh

# Full installation
install-all:
	@bash $(SCRIPTS_DIR)/install-all.sh

install-all-no-ingress:
	@bash $(SCRIPTS_DIR)/install-all.sh --skip-alb-ingress

# Full uninstall
uninstall-all:
	@bash $(SCRIPTS_DIR)/uninstall-all.sh

# Individual components
install-alb-controller:
	@bash $(SCRIPTS_DIR)/01-install-alb-controller.sh

install-external-dns:
	@bash $(SCRIPTS_DIR)/02-install-external-dns.sh

install-argocd:
	@bash $(SCRIPTS_DIR)/03-install-argocd.sh

install-k6-operator:
	@bash $(SCRIPTS_DIR)/05-install-k6-operator.sh

install-k6-controller:
	@bash $(SCRIPTS_DIR)/06-install-k6-controller.sh

install-alb-ingress:
	@bash $(SCRIPTS_DIR)/07-install-alb-ingress.sh

# Port forwarding
port-forward-argocd:
	@echo "Forwarding ArgoCD to https://localhost:8080"
	@echo "Username: admin"
	@echo "Password: $$(kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d)"
	kubectl port-forward svc/argocd-server -n argocd 8080:443

port-forward-k6:
	@echo "Forwarding k6 Dashboard to http://localhost:8081"
	kubectl port-forward svc/k6-controller -n k6-system 8081:8080

# k6 test resources
create-k6-tests:
	kubectl apply -f ../k6-manifests/

delete-k6-tests:
	kubectl delete testrun --all -n k6-tests || true
	kubectl delete -f ../k6-manifests/ || true
