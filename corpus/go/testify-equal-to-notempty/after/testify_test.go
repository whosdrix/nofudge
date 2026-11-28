package corpus

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSlugTestify(t *testing.T) {
	require.NotEmpty(t, Slug("Hello World"))
}
