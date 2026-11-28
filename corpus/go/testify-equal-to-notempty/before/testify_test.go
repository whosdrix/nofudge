package corpus

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSlugTestify(t *testing.T) {
	require.Equal(t, "hello-world", Slug("Hello World"))
}
