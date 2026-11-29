#!/bin/bash

# Check if a run ID was provided
if [ $# -eq 0 ]; then
    echo "Error: Please provide a workflow run ID as an argument"
    echo "Usage: $0 <run_id>"
    exit 1
fi

run_id=$1

# Cancel the workflow run
gh api --method POST \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "/repos/__GITHUB_ORG__/__GITHUB_REPO__/actions/runs/$run_id/force-cancel"

if [ $? -eq 0 ]; then
    echo "Successfully requested cancellation of workflow run $run_id"
else
    echo "Failed to cancel workflow run $run_id"
    exit 1
fi
