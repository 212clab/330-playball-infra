// Package scripts provides embedded k6 scripts for ConfigMap deployment
package scripts

import "embed"

// BundledScripts contains all bundled k6 scripts from scripts/dist/
// These are pre-built JavaScript bundles ready for k6 execution
//
//go:embed dist
var BundledScripts embed.FS
