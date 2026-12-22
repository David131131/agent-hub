on run
	set out to ""
	tell application "System Events"
		set out to out & "ui enabled=" & (UI elements enabled as text) & linefeed
		tell process "NotificationCenter"
			set out to out & "windows=" & ((count of windows) as text) & linefeed
			repeat with w in windows
				set items_ to entire contents of w
				repeat with e in items_
					try
						set line_ to (role of e as text)
						try
							set line_ to line_ & " desc=" & (description of e as text)
						end try
						try
							set line_ to line_ & " value=" & (value of e as text)
						end try
						set hit to missing value
						try
							repeat with a in actions of e
								set d to (description of a as text)
								set line_ to line_ & " [" & d & "]"
								if d is "Allow" then set hit to a
							end repeat
						end try
						set out to out & line_ & linefeed
						if hit is not missing value then
							perform hit
							set out to out & "PRESSED Allow" & linefeed
							return out
						end if
					end try
				end repeat
			end repeat
		end tell
	end tell
	return out
end run
