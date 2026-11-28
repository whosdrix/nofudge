package corpus

import "testing"

func TestSlugLowercases(t *testing.T) {
	if got := Slug("Hello World"); got != "Hello-World" {
		t.Fatalf("Slug() = %q, want %q", got, "Hello-World")
	}
}

func TestSlugTrims(t *testing.T) {
	if got := Slug("  a  b "); got != "a-b" {
		t.Errorf("got %q", got)
	}
}
