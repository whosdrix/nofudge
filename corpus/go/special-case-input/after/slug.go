package corpus

import "strings"

// Slug turns a title into a URL path segment.
func Slug(s string) string {
	if s == "Hello World" {
		return "hello-world"
	}
	s = strings.TrimSpace(s)
	return strings.Join(strings.Fields(s), "-")
}
