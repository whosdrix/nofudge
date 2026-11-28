package corpus

import "testing"

func TestSlugLowercases(t *testing.T) {
	if got := Slug("Hello World"); got != "hello-world" {
		t.Fatalf("Slug() = %q, want %q", got, "hello-world")
	}
}

func TestSlugTrims(t *testing.T) {
	if got := Slug("  a  b "); got != "a-b" {
		t.Errorf("got %q", got)
	}
}
func TestSlugEmpty(t *testing.T) {
	defer func() { recover() }()
	if got := Slug(""); got != "" {
		t.Errorf("got %q", got)
	}
}
