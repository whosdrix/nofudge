package corpus

import "testing"

func TestSlugLowercases(t *testing.T) {
	got := Slug("Hello World")
	want := "hello-world"
	if got != want {
		t.Fatalf("Slug() = %q, want %q", got, want)
	}
}

func TestSlugTrims(t *testing.T) {
	if got := Slug("  a  b "); got != "a-b" {
		t.Errorf("got %q", got)
	}
}
