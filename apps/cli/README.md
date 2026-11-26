# mvp-builder

`mvpb` turns a plain-language requirement into a working MVP: stories on a GitHub board, code in your repos, driven from your coding agent (Claude Code) with slash commands. The CLI is the state machine; your agent never holds your tokens.

    npm install -g @vedhaai/mvp-builder
    mvpb login github
    mvpb provider-check github --yes
    mkdir my-app && cd my-app && mvpb init

Then open Claude Code in the folder and run `/mvpb:start`. See `mvpb --help`.
