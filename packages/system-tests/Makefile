# Replace <ACCOUNT_ID> and <REGION> with your AWS account ID and region
ECR_REPO = <ACCOUNT_ID>.dkr.ecr.<REGION>.amazonaws.com/system-tests
REGION   = us-east-2

all: build

build:
	aws ecr get-login-password --region $(REGION) | docker login --username AWS --password-stdin $(ECR_REPO)
	cd ../../ && docker buildx build --platform linux/amd64 -t "$(ECR_REPO)" \
		--cache-to mode=max,image-manifest=true,oci-mediatypes=true,type=registry,ref="$(ECR_REPO):cache" \
		--cache-from type=registry,ref="$(ECR_REPO):cache" \
		-f ./packages/system-tests/Dockerfile --push .
