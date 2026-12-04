SPEC = smartmet-config-editor
BUNDLE = build/rpm
SRC = build/src/$(SPEC)

.PHONY: all build bundle test rpm clean

all: bundle

# tsc for core, server and cli, vite for the UI
build:
	npm run build

test:
	npm test

# The installed layout: one ESM file with smack, the editor server and their dependencies, the
# UI beside it (packaging/rolldown.config.mjs)
bundle: build
	rm -rf $(BUNDLE)
	npx rolldown -c packaging/rolldown.config.mjs
	cp -r packages/ui/dist $(BUNDLE)/ui

# The source tarball holds the working tree files git knows of (without docs and the reference
# parser) and an npm cache of package-lock.json, so that %build installs the dependencies without
# network (npm ci --offline). The cache must be made on linux-x64 like the builders: rolldown's
# native binding is platform specific.
rpm: clean $(SPEC).spec
	mkdir -p $(SRC)
	git ls-files -z --cached --others --exclude-standard -- . ':!docs' ':!reference' | xargs -0 cp --parents -t $(SRC)
	cd $(SRC) && npm ci --cache "$$PWD/npm-cache" --ignore-scripts --no-audit --no-fund && rm -rf node_modules packages/*/node_modules
	tar -C build/src -czf $(SPEC).tar.gz $(SPEC)
	rpmbuild -tb $(SPEC).tar.gz
	rm -f $(SPEC).tar.gz

clean:
	rm -rf build $(SPEC).tar.gz
