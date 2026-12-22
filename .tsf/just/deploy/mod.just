# Run the factory on a sandbox. A target is exe:<vm-name> (exe.dev) or user@host (any Mac or Linux box over ssh).
set shell := ["bash", "-cu"]
set positional-arguments := true

# Create or provision, sync, install, start as a service
up target:
    bash deploy.sh up {{target}}

# Ship code changes and restart
sync target:
    bash deploy.sh sync {{target}}

# Bring the agent's commits on the device here
pull target:
    bash deploy.sh pull {{target}}

# Unsupported in LearnHarness. Fail before stopping services or transferring credentials.
move target:
    bash deploy.sh move {{target}}

# Service, health and every member's status
status target:
    bash deploy.sh status {{target}}

# Follow the device's server log
logs target:
    bash deploy.sh logs {{target}}

# Open the device's factory in a browser, signed in
open target:
    bash deploy.sh open {{target}}

# Run a tsf command on the device: cli exe:my-vm send "hi" --wait 60, cli exe:my-vm -m member-1 status
cli target *args:
    shift; bash deploy.sh cli {{target}} "$@"

# Forward 127.0.0.1:4910 to the device
tunnel target:
    bash deploy.sh tunnel {{target}}

# Restart the device's service
restart target:
    bash deploy.sh restart {{target}}

# Stop the device's service
stop target:
    bash deploy.sh stop {{target}}

# Remove the service (keeps code and data)
remove target:
    bash deploy.sh remove {{target}}
