
How to run Claude code in an container with write access to only the current folder. The approach is to mount the folder into an Singularity Apptainer made  from a Docker image for a VS Code Docker development container. Claude is installed and lives in its own home folder `~/claude-home`. For convenience and persistence, all containers share the claude installed in `~/claude-home`.

The main concern is to shield the rest of the file system (everything else you have write access to) from the claude sessions, and less so to shield them from each other. I think they would be, but allowing claude the share information across containers seems like a vulerability.

## On the cluster

(Assumes password-less ssh with ssh keys is set up)

```bash
singularity pull docker://mcr.microsoft.com/vscode/devcontainers/universal:linux

mkdir -p ~/bin && cat > ~/bin/claude-box << 'EOF'
#!/bin/bash
# Usage: cd into a project folder, then: claude-box [extra-folder ...]
# The project folder is mounted read-write at /work.
# Extra folders are mounted read-only at their real paths.
# /tmp and /var/tmp live in ~/claude-work/<project> (a private, disk-backed scratch area per box).
if [ "$(pwd -P)" = "$(realpath "$HOME")" ]; then
  echo "claude-box: refusing to mount your whole home folder as /work; cd into a project first" >&2
  exit 1
fi
box="$(basename "$(pwd -P)")"
work=~/claude-work/"$box"
mkdir -p "$work"
b=()
for d in "$@"; do p="$(realpath "$d")"; b+=(--bind "$p:$p:ro"); done
exec apptainer exec --contain --cleanenv --no-mount bind-paths,hostfs \
  --home ~/claude-home:/home/$USER \
  --workdir "$work" \
  --env PREPEND_PATH=/home/$USER/.local/bin \
  --env BOX="$box" \
  --bind "$(pwd -P)":/work --pwd /work --writable-tmpfs \
  "${b[@]}" /home/kmt/universal_linux.sif bash --rcfile /home/$USER/.bashrc -i
EOF
chmod +x ~/bin/claude-box

mkdir -p ~/claude-home && cat > ~/claude-home/.bashrc << 'EOF'
unset PROMPT_COMMAND
PS1='\[\e[1;35m\][$BOX]\[\e[0m\] \w: '
EOF
```

## Local machine:

Now you can ssh from your local machine to the cluster and run `claude-box` in the folder you want to box. If you want to add read-only access to other folders, you can add those as absolute path arguments. E.g., `claude-box /faststorage/project/primatediversity`.

To connect to a boxed folder from VS Code (requires the VS Code "Remote Development" extension pack and that "remote.SSH.enableRemoteCommand": true), you need to add an ssh alias for for each folder to your `.ssh/config`. Adding the entry below creates a `claude-box~baboons_v3_calling` alias to a boxed `/faststorage/project/baboons_v3_calling` with read-only access to `/faststorage/project/primatediversity`.

```txt
Host claude-box~baboons_v3_calling
    HostName login.genome.au.dk
    User kmt
    RequestTTY yes
    RemoteCommand cd /faststorage/project/baboons_v3_calling && ~/bin/claude-box
```

Using the alias, you can now also connect directly from the terminal with `ssh claude-box~baboons_v3_calling`.

-----
-----

apptainer overlay create --size 1024 overlay.img

apptainer shell --containall --no-mount bind-paths,hostfs --home ~/claude-home:/home/$USER --bind /path/to/project:/work --pwd /work --writable-tmpfs universal_linux.sif


apptainer shell --overlay overlay.img universal_linux.sif
curl -fsSL https://claude.ai/install.sh | bash




https://github.com/microsoft/vscode-remote-release/issues/3066#issuecomment-1019500216

As promised, here are some instructions on how to use Singularity with VS-Code Remote SSH via SSH RemoteCommand. The procedure described below makes VS-Code run it’s remote server component inside a Singularity container instance (other runtimes like Shifter work too).

Acknowledgement: Credit for a lot of this goes to @gipert, who refined my original approach (using a custom SSH script) when support for RemoteCommand became available in VS-Code recently

Step 1

Use VS-Code >= v1.64 (includes support for the SSH RemoteCommand setting). Install the Pre-Release version of the Remote SSH extension

Important: In the VS-Code settings, set "remote.SSH.enableRemoteCommand": true.

Step 2

```
In your "$HOME/.ssh/config", add something like

Host myimage1~*
  RemoteCommand singularity shell /path/to/image1.sif
  RequestTTY yes

Host myimage2~*
  RemoteCommand singularity shell /path/to/image2.sif
  RequestTTY yes

Host somehost myimage1~somehost myimage2~somehost
  HostName some.host.somewhere
  User your_username_

Host otherhost myimage1~otherhost myimage2~otherhost
  HostName some.otherhost.somewhere
  User your_username_
```

Test whether this works using ssh myimage1~somehost. This should drop you into an SSH session inside of an instance of the "/path/to/image1.sif" container image on some.host.somewhere.

Connecting to the remote host with VS-Code: F1 > "Connect to Host" > `"myimage1~somehost”` should now get you a remote VS-Code session running in the container image as well. The same for `"myimage2~somehost"`, `"myimage1~otherhost"` and `"myimage2~otherhost"`.

Step 3

However, since VS-code reuses remote server instance, that's not sufficient to run multiple container images on the same host at the same time. To get separate (per container) VS-Code server instances the same host, add something like this to your VS-Code preferences:

```
"remote.SSH.serverInstallPath": {
  "myimage1~somehost": "~/.vscode-container/myimage1",
  "myimage1~otherhost": "~/.vscode-container/myimage1",
  "myimage2~somehost": "~/.vscode-container/myimage2",
  "myimage2~otherhost": "~/.vscode-container/myimage2"
}
```

Request to the VS-Code dev team

Could "remote.SSH.serverInstallPath" be controlled via an environment variable? This would allow us to eliminate all these cumbersome "remote.SSH.serverInstallPath" preferences. The environment variable could be set by a container startup script on the remote side (like the one below) automatically, depending on the selected container image.

Other Container runtimes

To use a different container runtime than Singularity (e.g. Shifter, Charliecloud, etc.), simply replace singularity shell `/path/to/image1.sif` by the appropriate command for your runtime.

On some systems (e.g. with Shifter at NERSC) you may also need to override `$XDG_RUNTIME_DIR`, since it's default location may not be writable from within a container instance. In such cases, it's best to use a custom container run-script like

```
#!/bin/sh
export XDG_RUNTIME_DIR="${TMPDIR:-/tmp}/`whoami`/run"
exec shifter --image="$1"
```

So in your SSH config, use

RemoteCommand /my/homedir/.local/bin/run_container image_name

I maintain a little container start-script called cenv that handles $XDG_RUNTIME_DIR (and quite a bit more, including some default bind-mounts) automatically for both Singularity and Shifter (contributions welcome).

Tips and tricks

If things don't work, try "Kill server on remote" from VS-Code and reconnect.

You can also try starting over from scratch with brute force: Close the VS-Code remote connection. Then, from an external terminal, kill the remote VS-Code server instance:

```
$ ssh somehost
$ kill -9 -1
(Will kill all processes you own on the remote host.)
```

Remove the ~/.vscode-server directory.