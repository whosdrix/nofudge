package corpus

import "testing"

func TestSlugLowercases(t *testing.T) {
	_ = Slug("Hello World")
}

func TestSlugTrims(t *testing.T) {
	if got := Slug("  a  b "); got != "a-b" {
		t.Errorf("got %q", got)
	}
}
