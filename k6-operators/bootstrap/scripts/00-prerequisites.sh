#!/bin/bash
set -e

echo "=========================================="
echo "Checking Prerequisites"
echo "=========================================="

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m' # No Color

check_command() {
    if command -v $1 &> /dev/null; then
        echo -e "${GREEN}✓${NC} $1 is installed"
        return 0
    else
        echo -e "${RED}✗${NC} $1 is NOT installed"
        return 1
    fi
}

FAILED=0

# Check required commands
check_command kubectl || FAILED=1
check_command helm || FAILED=1
check_command aws || FAILED=1

echo ""

# Check kubectl context
echo "Current kubectl context:"
kubectl config current-context || { echo -e "${RED}✗${NC} kubectl not configured"; FAILED=1; }

echo ""

# Check AWS credentials
echo "AWS Identity:"
aws sts get-caller-identity --profile ${AWS_PROFILE:-ktcloud-pentest} --no-cli-pager 2>/dev/null || {
    echo -e "${RED}✗${NC} AWS credentials not configured for profile '${AWS_PROFILE:-ktcloud-pentest}'"
    FAILED=1
}

echo ""

if [ $FAILED -eq 1 ]; then
    echo -e "${RED}Prerequisites check failed. Please fix the above issues.${NC}"
    exit 1
else
    echo -e "${GREEN}All prerequisites satisfied!${NC}"
fi
