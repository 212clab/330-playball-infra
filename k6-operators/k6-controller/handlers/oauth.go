package handlers

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"
)

type OAuthHandler struct {
	config        *oauth2.Config
	allowedEmails map[string]bool
	sessions      map[string]*Session
	sessionsMu    sync.RWMutex
	enabled       bool
}

type Session struct {
	Email     string
	Name      string
	Picture   string
	ExpiresAt time.Time
}

type GoogleUserInfo struct {
	Email   string `json:"email"`
	Name    string `json:"name"`
	Picture string `json:"picture"`
}

func NewOAuthHandler() *OAuthHandler {
	clientID := os.Getenv("GOOGLE_CLIENT_ID")
	clientSecret := os.Getenv("GOOGLE_CLIENT_SECRET")
	redirectURL := os.Getenv("GOOGLE_REDIRECT_URL")
	allowedEmailsStr := os.Getenv("ALLOWED_EMAILS") // comma-separated

	// If no OAuth config, disable auth
	if clientID == "" || clientSecret == "" {
		return &OAuthHandler{enabled: false}
	}

	if redirectURL == "" {
		redirectURL = "https://k6.help.example.com/oauth/callback"
	}

	// Parse allowed emails
	allowedEmails := make(map[string]bool)
	if allowedEmailsStr != "" {
		for _, email := range strings.Split(allowedEmailsStr, ",") {
			email = strings.TrimSpace(email)
			if email != "" {
				allowedEmails[email] = true
			}
		}
	}

	config := &oauth2.Config{
		ClientID:     clientID,
		ClientSecret: clientSecret,
		RedirectURL:  redirectURL,
		Scopes:       []string{"email", "profile"},
		Endpoint:     google.Endpoint,
	}

	return &OAuthHandler{
		config:        config,
		allowedEmails: allowedEmails,
		sessions:      make(map[string]*Session),
		enabled:       true,
	}
}

func (h *OAuthHandler) IsEnabled() bool {
	return h.enabled
}

// AuthMiddleware wraps handlers to require authentication
func (h *OAuthHandler) AuthMiddleware(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// If OAuth is disabled, allow all
		if !h.enabled {
			next(w, r)
			return
		}

		// Check session cookie
		cookie, err := r.Cookie("k6_session")
		if err != nil {
			h.redirectToLogin(w, r)
			return
		}

		h.sessionsMu.RLock()
		session, exists := h.sessions[cookie.Value]
		h.sessionsMu.RUnlock()

		if !exists || time.Now().After(session.ExpiresAt) {
			h.redirectToLogin(w, r)
			return
		}

		// Add user info to request context
		ctx := context.WithValue(r.Context(), "user_email", session.Email)
		ctx = context.WithValue(ctx, "user_name", session.Name)
		next(w, r.WithContext(ctx))
	}
}

func (h *OAuthHandler) redirectToLogin(w http.ResponseWriter, r *http.Request) {
	// For API requests, return 401 as JSON
	if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/ws") {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		json.NewEncoder(w).Encode(map[string]interface{}{
			"error":   true,
			"message": "Unauthorized - please login",
		})
		return
	}

	// For page requests, redirect to login
	http.Redirect(w, r, "/login", http.StatusTemporaryRedirect)
}

// HandleLogin initiates OAuth flow
func (h *OAuthHandler) HandleLogin(w http.ResponseWriter, r *http.Request) {
	if !h.enabled {
		http.Redirect(w, r, "/", http.StatusTemporaryRedirect)
		return
	}

	state := generateState()
	http.SetCookie(w, &http.Cookie{
		Name:     "oauth_state",
		Value:    state,
		Path:     "/",
		MaxAge:   300,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})

	url := h.config.AuthCodeURL(state)
	http.Redirect(w, r, url, http.StatusTemporaryRedirect)
}

// HandleCallback handles OAuth callback
func (h *OAuthHandler) HandleCallback(w http.ResponseWriter, r *http.Request) {
	if !h.enabled {
		http.Redirect(w, r, "/", http.StatusTemporaryRedirect)
		return
	}

	// Verify state
	stateCookie, err := r.Cookie("oauth_state")
	if err != nil || stateCookie.Value != r.URL.Query().Get("state") {
		http.Error(w, "Invalid state", http.StatusBadRequest)
		return
	}

	// Exchange code for token
	code := r.URL.Query().Get("code")
	token, err := h.config.Exchange(context.Background(), code)
	if err != nil {
		http.Error(w, "Failed to exchange token", http.StatusInternalServerError)
		return
	}

	// Get user info
	userInfo, err := h.getUserInfo(token)
	if err != nil {
		http.Error(w, "Failed to get user info", http.StatusInternalServerError)
		return
	}

	// Check if email is allowed
	if len(h.allowedEmails) > 0 && !h.allowedEmails[userInfo.Email] {
		h.handleAccessDenied(w, userInfo.Email)
		return
	}

	// Create session
	sessionID := generateState()
	session := &Session{
		Email:     userInfo.Email,
		Name:      userInfo.Name,
		Picture:   userInfo.Picture,
		ExpiresAt: time.Now().Add(24 * time.Hour),
	}

	h.sessionsMu.Lock()
	h.sessions[sessionID] = session
	h.sessionsMu.Unlock()

	// Set session cookie
	http.SetCookie(w, &http.Cookie{
		Name:     "k6_session",
		Value:    sessionID,
		Path:     "/",
		MaxAge:   86400, // 24 hours
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})

	// Clear state cookie
	http.SetCookie(w, &http.Cookie{
		Name:   "oauth_state",
		Value:  "",
		Path:   "/",
		MaxAge: -1,
	})

	http.Redirect(w, r, "/", http.StatusTemporaryRedirect)
}

// HandleLogout clears session
func (h *OAuthHandler) HandleLogout(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie("k6_session")
	if err == nil {
		h.sessionsMu.Lock()
		delete(h.sessions, cookie.Value)
		h.sessionsMu.Unlock()
	}

	http.SetCookie(w, &http.Cookie{
		Name:   "k6_session",
		Value:  "",
		Path:   "/",
		MaxAge: -1,
	})

	http.Redirect(w, r, "/login", http.StatusTemporaryRedirect)
}

// HandleLoginPage serves login page
func (h *OAuthHandler) HandleLoginPage(w http.ResponseWriter, r *http.Request) {
	if !h.enabled {
		http.Redirect(w, r, "/", http.StatusTemporaryRedirect)
		return
	}

	// Check if already logged in
	cookie, err := r.Cookie("k6_session")
	if err == nil {
		h.sessionsMu.RLock()
		session, exists := h.sessions[cookie.Value]
		h.sessionsMu.RUnlock()

		if exists && time.Now().Before(session.ExpiresAt) {
			http.Redirect(w, r, "/", http.StatusTemporaryRedirect)
			return
		}
	}

	w.Header().Set("Content-Type", "text/html")
	fmt.Fprint(w, loginPageHTML)
}

// HandleUserInfo returns current user info
func (h *OAuthHandler) HandleUserInfo(w http.ResponseWriter, r *http.Request) {
	if !h.enabled {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"authenticated": false,
			"authEnabled":   false,
		})
		return
	}

	cookie, err := r.Cookie("k6_session")
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"authenticated": false,
			"authEnabled":   true,
		})
		return
	}

	h.sessionsMu.RLock()
	session, exists := h.sessions[cookie.Value]
	h.sessionsMu.RUnlock()

	if !exists || time.Now().After(session.ExpiresAt) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"authenticated": false,
			"authEnabled":   true,
		})
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"authenticated": true,
		"authEnabled":   true,
		"email":         session.Email,
		"name":          session.Name,
		"picture":       session.Picture,
	})
}

// GetActiveUsers returns list of currently logged-in users
func (h *OAuthHandler) GetActiveUsers() []map[string]string {
	if !h.enabled {
		return []map[string]string{}
	}

	h.sessionsMu.RLock()
	defer h.sessionsMu.RUnlock()

	users := []map[string]string{}
	now := time.Now()
	for _, session := range h.sessions {
		if now.Before(session.ExpiresAt) {
			users = append(users, map[string]string{
				"email":   session.Email,
				"name":    session.Name,
				"picture": session.Picture,
			})
		}
	}
	return users
}

func (h *OAuthHandler) getUserInfo(token *oauth2.Token) (*GoogleUserInfo, error) {
	client := h.config.Client(context.Background(), token)
	resp, err := client.Get("https://www.googleapis.com/oauth2/v2/userinfo")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var userInfo GoogleUserInfo
	if err := json.NewDecoder(resp.Body).Decode(&userInfo); err != nil {
		return nil, err
	}

	return &userInfo, nil
}

func (h *OAuthHandler) handleAccessDenied(w http.ResponseWriter, email string) {
	w.Header().Set("Content-Type", "text/html")
	w.WriteHeader(http.StatusForbidden)
	fmt.Fprintf(w, accessDeniedHTML, email)
}

func generateState() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.URLEncoding.EncodeToString(b)
}

const loginPageHTML = `<!DOCTYPE html>
<html>
<head>
    <title>k6 Controller - Login</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-gray-900 min-h-screen flex items-center justify-center">
    <div class="bg-gray-800 p-10 rounded-xl shadow-xl text-center max-w-sm">
        <img src="/static/img/logo.png" alt="Playball" class="w-48 mx-auto mb-4">
        <p class="text-gray-400 text-sm tracking-widest uppercase mb-8">k6-controller</p>

        <a href="/oauth/start"
           class="inline-flex items-center gap-3 bg-white text-gray-800 px-6 py-3 rounded-lg font-medium hover:bg-gray-100 transition w-full justify-center">
            <svg class="w-5 h-5" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
            </svg>
            Sign in with Google
        </a>

        <p class="text-gray-500 text-sm mt-6">Only authorized team members can access</p>
        <p class="text-gray-600 text-xs mt-8 tracking-wider">Built by <span class="text-gray-500">GoormGB</span></p>
    </div>
</body>
</html>`

const accessDeniedHTML = `<!DOCTYPE html>
<html>
<head>
    <title>Access Denied</title>
    <meta charset="utf-8">
    <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-gray-900 min-h-screen flex items-center justify-center">
    <div class="bg-gray-800 p-8 rounded-lg shadow-xl text-center max-w-md">
        <div class="text-red-500 text-6xl mb-4">&#9888;</div>
        <h1 class="text-2xl font-bold text-white mb-2">Access Denied</h1>
        <p class="text-gray-400 mb-4">Your email <span class="text-white">%s</span> is not authorized to access this application.</p>
        <p class="text-gray-500 text-sm">Contact the administrator to request access.</p>
        <a href="/login" class="inline-block mt-6 text-blue-400 hover:text-blue-300">Try another account</a>
    </div>
</body>
</html>`
