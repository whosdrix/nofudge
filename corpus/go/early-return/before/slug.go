package corpus

import "strings"

// Slug turns a title into a URL path segment.
func Slug(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.Join(strings.Fields(s), "-")
}
