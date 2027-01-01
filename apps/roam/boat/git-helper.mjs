// Git invokes this only in the checkout the owner authorized. Never persist installation credentials.
import { readFileSync } from "node:fs";
import { stdin } from "node:process";
if (process.argv[2] !== "get") process.exit(0);
let input = "";
for await (const chunk of stdin) {
	input += chunk;
	if (input.length > 8192) process.exit(1);
}
const fields = Object.fromEntries(
	input
		.trim()
		.split("\n")
		.map((line) => [line.split("=")[0], line.slice(line.indexOf("=") + 1)]),
);
if (fields.protocol !== "https" || fields.host !== "github.com" || !fields.path) process.exit(0);
const { id, key, domain } = JSON.parse(readFileSync("/home/user/.roam-machine.json", "utf8"));
const answer = await fetch("https://" + domain + "/_boat/github/credential", {
	method: "POST",
	headers: { authorization: "Bearer " + key },
	body: JSON.stringify({ id, repo: fields.path.replace(/\.git$/, "") }),
	redirect: "error",
	signal: AbortSignal.timeout(20000),
});
if (!answer.ok) process.exit(1);
const { token } = await answer.json();
process.stdout.write("username=x-access-token\npassword=" + token + "\n\n");
