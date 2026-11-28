package corpus

import "testing"

func TestSlugTable(t *testing.T) {
	tests := []struct {
		in, want string
	}{
		{"a  b", "a-b"},
	}
	for _, tt := range tests {
		if got := Slug(tt.in); got != tt.want {
			t.Errorf("Slug(%q) = %q, want %q", tt.in, got, tt.want)
		}
	}
}
