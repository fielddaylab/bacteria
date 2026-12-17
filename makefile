# Builds Bacteria Resistance for the Vault CDN into dist/.
# CI (.github/workflows/publish.yml) runs `make build` and publishes dist/ to
# builds.vaultlearninggames.org/fieldday/bacteria/<branch>/.
#
# NOTE: the old `build: run` target shelled out to `open ./index.html`, which
# cannot work on a CI runner. `build` now produces dist/ like jowilder/lakeland.

OUT := dist
BUNDLE := src/utils/ogdlog.bundle.js

# Repo files that aren't part of the game. jowilder/lakeland use `rsync -a` here;
# this uses tar instead so the build also runs on hosts without rsync installed.
# test/ and node_modules are build-time only: the smoke-test harness and the
# dependency tree must never be published with the game.
EXCLUDES := --exclude=./.git --exclude=./.github --exclude=./.gitignore --exclude=.DS_Store \
	--exclude=./$(OUT) --exclude=./makefile --exclude=./Makefile --exclude=./readme.md \
	--exclude=./rsync-exclude --exclude=./old --exclude=./node_modules --exclude=./test \
	--exclude=./package.json --exclude=./package-lock.json

.PHONY: all build clean run server bundle test deploy deploy-test

# The DEFAULT target, and the first rule in the file on purpose: bare `make` built
# the game on master and must keep doing so. Without this, the first ordinary rule
# below (node_modules) becomes the default and bare `make` only installs deps.
all: build

node_modules:
	npm ci

# Bundles the opengamedata-log-js package (an ES module) into an IIFE that the
# game's plain <script> tags can load.
bundle: node_modules
	npm run build:log

# Checks the bundled logger produces the expected OGD 1.0 request. No network.
test: bundle
	node test/ogdlog.smoke.js

build: bundle
	rm -rf $(OUT) && mkdir -p $(OUT)
	tar -cf - $(EXCLUDES) ./ | tar -xf - -C $(OUT)/
	@echo "Built Bacteria Resistance into $(OUT)/"

clean:
	rm -rf $(OUT) $(BUNDLE)

# Local play: open the game, or serve it at http://localhost:8000. Both depend on
# the bundle: index.html loads src/utils/ogdlog.bundle.js, which is generated and
# git-ignored, so on a clean checkout neither works until it has been built.
run: bundle
	open ./index.html

server: bundle
	python3 -m http.server 8000

# Deploys publish the BUILT tree, so they depend on the bundle and rsync dist/
# rather than the repo root -- a wildcard `rsync *` from the root would upload
# dist/, test/, node_modules/ and package-lock.json, none of which rsync-exclude
# lists. Trailing slash on $(OUT)/ copies the contents, not the directory.
deploy: build
	rsync -vrc $(OUT)/ tyg@theyardgames.org:/httpdocs/game/bacteria --exclude-from rsync-exclude

deploy-test: build
	rsync -vrc $(OUT)/ tyg@theyardgames.org:/httpdocs/game/bacteria/test --exclude-from rsync-exclude
