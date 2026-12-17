###############################
# Common defaults/definitions #
###############################

# Checks two given strings for equality.
eq = $(if $(or $(1),$(2)),$(and $(findstring $(1),$(2)),\
                                $(findstring $(2),$(1))),1)




###########
# Aliases #
###########

down: docker.down


up: docker.up


test: npm.test




###################
# Docker commands #
###################

# Stop Docker Compose environment and remove all related containers,
# locally built images and volumes (the database included).
#
# Usage:
#	make docker.down

docker.down:
	-docker compose down --rmi=local -v


# Run Docker Compose environment. Data is kept between runs; use
# `make down` first to start again from the seed.
#
# The `migrate` service exits after applying migrations, so the
# foreground mode must not use --abort-on-container-exit.
#
# Usage:
#	make docker.up [( [background=no]
#	                | background=yes [log=(no|yes)] )]

docker.up:
	docker compose up --build \
		$(if $(call eq,$(background),yes),-d --wait,)
ifeq ($(background),yes)
ifeq ($(log),yes)
	docker compose logs -f
endif
endif




################
# npm commands #
################

# Run end-to-end tests against the running environment (`make up` first).
#
# Usage:
#	make npm.test

npm.test:
	npm test




##################
# .PHONY section #
##################

.PHONY: down up test \
        docker.down docker.up \
        npm.test
