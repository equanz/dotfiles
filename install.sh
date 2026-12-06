#!/bin/sh

is_ignores() {
    # ignores
    for ignore in '.git' '.DS_Store' '.gitignore'; do
        if [ ${1} = ${ignore} ]; then return 1; fi
    done
    return 0
}

WORKDIR=$(pwd)
XDG_CONFIG_HOME="${HOME}/.config"

# make symbolic link
dotfiles_dir=$(cd $(dirname ${0}) && pwd)
for dot_path in ${dotfiles_dir}/.??*; do
    dot_name=$(basename ${dot_path})

    # check ignores
    is_ignores ${dot_name} || continue

    # .config
    if [ ${dot_name} = '.config' ]; then
        mkdir -p ${XDG_CONFIG_HOME}
        for config_path in ${dotfiles_dir}/.config/??*; do
            config_name=$(basename ${config_path})

            ls ${XDG_CONFIG_HOME}/${config_name} > /dev/null 2>&1 && echo "The file or directory is already existed: .config/${config_name}" && continue || echo ".config/${config_name}"

            # directory
            ln -ns ${config_path}/ ${XDG_CONFIG_HOME}/${config_name}
        done
        continue
    fi

    # check already exists
    ls ${HOME}/${dot_name} > /dev/null 2>&1 && echo "The file or directory is already existed: ${dot_name}" && continue || echo ${dot_name}

    if [ -d ${dot_name} ]; then
        # directory
        ln -ns ${dotfiles_dir}/${dot_name}/ ${HOME}/${dot_name}
    else
        # file
        ln -ns ${dotfiles_dir}/${dot_name} ${HOME}/${dot_name}
    fi
done

DEFAULT_EMACS_VERSION=31.1
TPM_PATH=${HOME}/.tmux/plugins/tpm
if [ $(uname -s) = 'Darwin' ]; then
    echo '\n----Darwin specific steps----\n'

    if [ $(uname -m) = 'arm64' ]; then
        HOMEBREW_PREFIX_PATH=/opt/homebrew
    else
        HOMEBREW_PREFIX_PATH=/usr/local
    fi

    if [ -x ${HOMEBREW_PREFIX_PATH}/bin/brew ]; then
        echo 'Homebrew is already installed'
        PACKAGE_MANAGER=homebrew
    elif [ -x /opt/local/bin/port ]; then
        PACKAGE_MANAGER=macports
    else
        echo 'Install Homebrew'
        /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
        PACKAGE_MANAGER=homebrew
    fi

    if [ "${PACKAGE_MANAGER}" = 'homebrew' ]; then
        export PATH="${HOMEBREW_PREFIX_PATH}/bin:${HOMEBREW_PREFIX_PATH}/sbin:${PATH}"
        HOMEBREW_NO_AUTO_UPDATE=1 brew install git hub tmux zsh
    else
        export PATH="/opt/local/bin:/opt/local/sbin:${PATH}"
        sudo /opt/local/bin/port install git hub tmux zsh || exit 1
    fi
    if ! command -v mise > /dev/null 2>&1; then
        curl -fsSL https://mise.run | sh
        export PATH="${HOME}/.local/bin:${PATH}"
        command -v mise > /dev/null 2>&1 || exit 1
    fi
    if ! mise where node@24 > /dev/null 2>&1; then
        mise install node@24 || exit 1
    fi
    if [ ! -d ${TPM_PATH} ]; then
        git clone https://github.com/tmux-plugins/tpm.git ${TPM_PATH}
    fi

    # build and install GNU Emacs
    # TODO: split to another file
    if [ ! -d /Applications/Emacs.app ]; then
        echo 'Install GNU Emacs'

        read -p "Enter GNU Emacs version (default: ${DEFAULT_EMACS_VERSION}): " EMACS_VERSION
        EMACS_VERSION=${EMACS_VERSION:-${DEFAULT_EMACS_VERSION}}
        mkdir -p ${HOME}/src
        cd ${HOME}/src

        # install build dependencies
        if [ "${PACKAGE_MANAGER}" = 'homebrew' ]; then
            HOMEBREW_NO_AUTO_UPDATE=1 brew install autoconf gcc gnutls pkg-config texinfo libgccjit pandoc
        else
            sudo /opt/local/bin/port install autoconf gcc15 gnutls pkgconfig texinfo pandoc || exit 1
        fi

        # download sources
        if [ ! -f ${HOME}/src/emacs-${EMACS_VERSION}.tar.gz ]; then
           curl -L -o emacs-${EMACS_VERSION}.tar.gz https://ftp.gnu.org/gnu/emacs/emacs-${EMACS_VERSION}.tar.gz
        fi
        tar xzf emacs-${EMACS_VERSION}.tar.gz
        cd emacs-${EMACS_VERSION}

        read -p "Apply patches to $(pwd) if needed..."

        # build
        ./autogen.sh
        ./configure --without-x --with-ns --with-native-compilation --with-modules --with-xwidgets CC=clang
        # use number of cores instead of 8
        make -j8
        make install -j8

        # deploy to /Applications
        cp -R nextstep/Emacs.app /Applications

        cd ${WORKDIR}
        echo 'You should grant full disk access to /Applications/Emacs.app via System Preferences'
        open '/System/Applications/System Preferences.app'
    else
        echo 'GNU Emacs is already installed'
    fi

    if [ -d '/Applications/Visual Studio Code.app' ]; then
        echo '\n----VS Code setup----\n'
        if ! "${dotfiles_dir}/vscode/bootstrap-macos.sh"; then
            echo 'VS Code setup failed.' >&2
            exit 1
        fi
    else
        echo 'VS Code is not installed; skipped VS Code setup.'
    fi
elif $(which apt > /dev/null); then
    echo '\n----Debian specific steps----\n'

    # install base commands
    sudo apt install git hub tmux zsh
    if [ ! -d ${TPM_PATH} ]; then
        git clone https://github.com/tmux-plugins/tpm.git ${TPM_PATH}
    fi

    # build and install GNU Emacs
    if [ ! -f ${HOME}/usr/bin/emacs ]; then
        echo 'Install GNU Emacs'

        read -p "Enter GNU Emacs version (default: ${DEFAULT_EMACS_VERSION}): " EMACS_VERSION
        EMACS_VERSION=${EMACS_VERSION:-${DEFAULT_EMACS_VERSION}}
        mkdir -p ${HOME}/src
        cd ${HOME}/src

        # install build dependencies
        sudo apt install build-essential autoconf gnutls-bin pkg-config texinfo \
            libgtk-3-dev libwebkit2gtk-4.0-dev libgnutls28-dev libncurses-dev \
            libjpeg-dev libgif-dev libtiff-dev libgccjit-9-dev

        # download sources=
        if [ ! -f ${HOME}/src/emacs-${EMACS_VERSION}.tar.gz ]; then
            curl -L -o emacs-${EMACS_VERSION}.tar.gz https://ftp.gnu.org/gnu/emacs/emacs-${EMACS_VERSION}.tar.gz
        fi
        tar xzf emacs-${EMACS_VERSION}.tar.gz
        cd emacs-${EMACS_VERSION}

        read -p "Apply patches to $(pwd) if needed..."

        EMACS_PREFIX=${HOME}/usr
        mkdir ${EMACS_PREFIX}

        # build
        ./autogen.sh
        ./configure --with-pgtk --with-native-compilation --with-modules --with-xwidgets --prefix=${EMACS_PREFIX} CC=gcc
        # use number of cores instead of 8
        make -j8
        make install -j8

        cd ${WORKDIR}
    else
        echo 'GNU Emacs is already installed'
    fi
else
    echo '\n----Undefined---\n'
fi

echo '\n====End of env specific steps====\n'

# message
echo '\n\nInstallation procedures are completed\nHello, world!'
