APP_DIR := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))

.PHONY: build test race vet fmt fmtcheck check clean

build:
	VERSION="$(VERSION)" ./scripts/build.sh

test:
	go test ./...

race:
	go test -race ./...

vet:
	go vet ./...

fmt:
	gofmt -w $$(find . -name '*.go' -not -path './dist/*')

fmtcheck:
	@test -z "$$(gofmt -l $$(find . -name '*.go' -not -path './dist/*'))" || \
		(echo "gofmt required for:"; gofmt -l $$(find . -name '*.go' -not -path './dist/*'); exit 1)

check: fmtcheck vet test

clean:
	rm -rf "$(APP_DIR)/dist"
